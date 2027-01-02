using System;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace CodexMonitor {
    // The meter is a no-activate, per-pixel alpha Windows overlay.
    sealed class SpeedBar:MeterLayer {
        [DllImport("user32.dll")]static extern IntPtr GetForegroundWindow();
        readonly HostWindow windows;
        readonly Timer follow=new Timer{Interval=180};
        readonly string settings=Path.Combine(Program.Local,"inline-meter.txt");
        readonly Func<Reading> read;
        readonly RateTarget target;
        readonly AgentTip agentTip=new AgentTip();
        readonly ReplyFooters footers=new ReplyFooters();
        internal bool ActiveFooters=true;
        internal int AutoPalette;
        readonly float zoom;
        bool locked=true,manual;
        internal bool ActiveBar=true;
        int dx,dy;
        Point? anchor;
        Point start,origin;
        string previous;
        IntPtr host;
        Rectangle viewport;
        Slot? slot;
        long retry,validUntil,requestedAt;
        bool checkingMiss;
        int view,requestedView,hostGeneration,probes;
        Task<Slot?> request;
        Rectangle requestedArea;
        IntPtr requestedWindow;
        int theme;
        string lastMode;
        static long Now {get{return DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();}}
        [DllImport("user32.dll")]static extern IntPtr SetCapture(IntPtr hwnd);
        [DllImport("user32.dll")]static extern bool ReleaseCapture();
        long adjustUntil;
        protected override bool AcceptDrag{get{return !locked;}}
        protected override void WndProc(ref Message m) {
            if(!locked){
                if(m.Msg==0x201){anchor=Cursor.Position;start=location;SetCapture(Handle);return;}
                if(m.Msg==0x200 && anchor.HasValue){
                    Point p=Cursor.Position;
                    Move(new Point(start.X+p.X-anchor.Value.X,start.Y+p.Y-anchor.Value.Y));
                    return;
                }
                if(m.Msg==0x202 && anchor.HasValue){
                    dx=(int)Math.Round((location.X-origin.X)/zoom);
                    dy=(int)Math.Round((location.Y-origin.Y)/zoom);
                    manual=true;anchor=null;ReleaseCapture();Save();
                    adjustUntil=0; // Relock on the next timer tick, outside WndProc.
                    return;
                }
                if(m.Msg==0x215){anchor=null;adjustUntil=0;}
            }
            base.WndProc(ref m);
        }
        internal bool Locked {
            get{return locked;}
            set {
                if(locked==value)return;
                HideMeter();
                if(Handle!=IntPtr.Zero)DestroyHandle();
                locked=value;adjustUntil=Now+15000;
            }
        }
        internal int Palette {
            get{return theme;}
            set{theme=value;previous=null;Save();}
        }
        internal SpeedBar(Func<Reading> source,float scale,Action<IntPtr> showPanel,HostWindow tracker=null) {
            windows=tracker??new HostWindow();hostGeneration=windows.Generation;
            target=new RateTarget(()=>{
                var current=read();
                if(current!=null && current.view==view && Now<validUntil && ActiveBar && locked && visible && host!=IntPtr.Zero && host==GetForegroundWindow()
                   && HostWindow.Displayable(host) && !anchor.HasValue)showPanel(host);
            });
            read=source;zoom=scale;
            try{
                if(File.Exists(settings)){
                    var a=File.ReadAllText(settings).Split(',');
                    dx=int.Parse(a[0]);dy=int.Parse(a[1]);ActiveBar=a[2]=="1";
                    manual=a[3]=="1";theme=int.Parse(a[4]);ActiveFooters=a.Length<6||a[5]=="1";
                } else {
                    var legacy=Path.Combine(Program.Local,"speed-position.txt");
                    if(File.Exists(legacy))ActiveBar=File.ReadAllText(legacy).EndsWith(",1");
                }
            }catch(Exception){dx=dy=0;manual=false;}
            follow.Tick+=(s,e)=>UpdateBar();follow.Start();
        }
        internal void Save() {
            try{File.WriteAllText(settings,dx+","+dy+","+(ActiveBar?"1":"0")+","+(manual?"1":"0")+","+theme+","+(ActiveFooters?"1":"0"));}
            catch(IOException){}catch(UnauthorizedAccessException){}
        }
        internal IntPtr PanelTarget(){
            return windows.PanelTarget(GetForegroundWindow(),zoom,Now);
        }
        internal void ResetLocation(){dx=dy=0;manual=false;ActiveBar=true;retry=0;Locked=true;Save();UpdateBar();}
        internal void HideMeter(){
            agentTip.Clear();
            target.Hide();
            Conceal();
            previous=null;
        }
        void SuspendMeter(bool hostChanged=false){
            // UI Automation calls against a closing window may not return.
            // Keep the single pending probe on ordinary view/layout changes.
            if(hostChanged)request=null;
            footers.Reset(hostChanged);HideMeter();slot=null;viewport=Rectangle.Empty;requestedWindow=IntPtr.Zero;validUntil=0;checkingMiss=false;
        }
        void GetSlot(Rectangle rc,IntPtr hwnd,long now){
            if(viewport!=rc){
                if(viewport.Size!=rc.Size){slot=null;}
                else if(slot.HasValue){
                    var p=slot.Value; p.X+=rc.Left-viewport.Left;p.Left+=rc.Left-viewport.Left;p.Right+=rc.Left-viewport.Left;p.MidY+=rc.Top-viewport.Top;
                    if(p.EditBottom!=Int32.MinValue)p.EditBottom+=rc.Top-viewport.Top;
                    slot=p;
                }
                viewport=rc;retry=now+130;
            }
            if(request!=null && request.IsCompleted){
                if(requestedWindow==hwnd && requestedArea==rc && requestedView==view){
                    var result=now-requestedAt<1350?request.Result:null;
                    // A single layout frame may have no toolbar. Probe immediately
                    // while the same route is valid. A route change always hides now.
                    if(!result.HasValue && slot.HasValue && !checkingMiss && now<validUntil){
                        checkingMiss=true;retry=now;
                    }else{
                        checkingMiss=false;slot=result;
                        validUntil=now+2900;
                        retry=now+(result.HasValue?1320:780);
                    }
                }
                request=null;
            }
            // Allow one replacement beside a stranded old-host probe. Never
            // accumulate an unbounded queue when switching windows repeatedly.
            if(request==null && now>=retry && System.Threading.Volatile.Read(ref probes)<2){
                requestedArea=rc;requestedWindow=hwnd;requestedView=view;requestedAt=now;
                System.Threading.Interlocked.Increment(ref probes);
                request=Task.Run<Slot?>(()=>{
                    try{return ComposerLayout.Probe(hwnd,rc,zoom);}
                    catch(Exception){return null;}
                    finally{System.Threading.Interlocked.Decrement(ref probes);}
                });
            }
        }
        void Mode(string value){
            if(lastMode==value)return;
            lastMode=value;
            try{File.WriteAllText(Path.Combine(Program.Local,"meter-layout.txt"),value);}
            catch(IOException){}catch(UnauthorizedAccessException){}
        }
        void UpdateBar() {
            if(!locked && Now>=adjustUntil){
                if(anchor.HasValue){anchor=null;ReleaseCapture();}
                Locked=true;
            }
            if(anchor.HasValue)return;
            if(!ActiveBar&&!ActiveFooters){SuspendMeter();return;}
            long now=Now;
            IntPtr h=windows.Select(GetForegroundWindow(),zoom,now);
            if(host!=h || hostGeneration!=windows.Generation){
                SuspendMeter(true);host=h;hostGeneration=windows.Generation;FollowWindow(h);
            }
            Rectangle rc;
            if(!HostWindow.Bounds(h,out rc)||rc.Width<320*zoom||rc.Height<250*zoom){
                SuspendMeter();Mode("hidden-window");return;
            }
            var v=read();
            if(v==null || v.view<=0){SuspendMeter();Mode("hidden-no-thread");return;}
            if(view!=v.view){SuspendMeter();view=v.view;}
            GetSlot(rc,h,now);
            if(!slot.HasValue || now>validUntil){
                footers.Reset();HideMeter();
                if(request==null || validUntil>0)Mode("hidden-no-composer");
                return;
            }
            Slot area=slot.Value;
            if(ActiveFooters && locked)footers.Update(h,rc,area,v,zoom,AutoPalette);
            else footers.Reset();
            if(!ActiveBar){HideMeter();return;}
            int available=(int)(area.Width/zoom);
            int width=InlineMeter.Fit(available);
            int w=(int)Math.Ceiling(width*zoom),height=(int)Math.Ceiling(InlineMeter.Height*zoom);
            string mode=width<InlineMeter.Slim?"rate":manual?"manual":"toolbar";
            origin=new Point(rc.Left+rc.Width/2,rc.Bottom);
            Point? saved=manual?(Point?)new Point(origin.X+(int)Math.Round(dx*zoom),origin.Y+(int)Math.Round(dy*zoom)):null;
            Point pos=area.Place(rc,new Size(w,height),saved,zoom);
            if(pos.Y<=area.EditBottom){HideMeter();Mode("hidden-edit-overlap");return;}
            int palette=theme==0?AutoPalette:theme;
            bool combined=AgentUsage.Combined(v.agents);
            bool expand=locked && target.Hover && width<InlineMeter.Slim && !combined;
            Point layer=expand?InlineMeter.DetailOrigin(pos,rc,width,zoom):pos;
            if(layer.Y<rc.Top || layer.X>pos.X)layer=pos;
            int offset=layer==pos?-1:pos.X-layer.X;
            string stamp=offset+"|"+v.prior+"|"+width+"|"+InlineMeter.Percent(v==null?null:v.turnCacheHitPercent)+"|"+
                InlineMeter.Rate(v==null?null:v.turnRate)+"|"+InlineMeter.Count(v==null?null:v.turnInput)+"|"+
                InlineMeter.Count(v==null?null:v.turnOutput)+"|"+palette+"|"+locked+"|"+target.Hover+"|"+combined;
            if(stamp!=previous||!visible){
                using(var bitmap=InlineMeter.Paint(v,zoom,width,palette,!locked,v.prior,target.Hover,offset,combined)){
                    if(!Present(bitmap,layer)){HideMeter();return;}
                }
                previous=stamp;
            } else Move(layer);
            if(locked)target.Place(pos,width,zoom,h);
            if(locked && visible && combined)
                agentTip.Update(h,rc,new Rectangle(pos,new Size(w,height)),zoom,palette==1,v.agents,v.view,v.prior);
            else agentTip.Clear();
            Mode(mode+"-"+width+(v.prior?"-previous":""));
        }
        public override void Dispose(){
            follow.Dispose();target.Dispose();agentTip.Dispose();footers.Dispose();base.Dispose();
        }
    }
}
