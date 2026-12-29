using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows.Automation;
using System.Windows.Forms;

namespace CodexMonitor {
    sealed class ReplyUsage {
        public long end {get;set;}
        public long? total {get;set;}
        public double? hit {get;set;}
        public double? usd {get;set;}
        public int missing {get;set;}
        internal string Clock {get{return DateTimeOffset.FromUnixTimeMilliseconds(end).ToLocalTime().ToString("HH:mm",CultureInfo.InvariantCulture);}}
    }

    static class ReplyInk {
        static readonly CultureInfo En=CultureInfo.InvariantCulture;
        internal static string Tokens(long? n){
            if(!n.HasValue||n.Value<0)return "—";
            double x=n.Value;int unit=0;
            while(x>=999.995 && unit<6){unit++;x/=1000;}
            return x.ToString("0.##",En)+(unit==0?"":" KMBTPE"[unit].ToString());
        }
        internal static string Money(ReplyUsage v){
            if(!v.usd.HasValue)return "未计价";
            double usd=v.usd.Value;
            return (usd>0 && usd<0.0001?"<$0.0001":"≈$"+usd.ToString(usd>0&&usd<0.01?"0.0000":"0.00",En))+(v.missing>0?"*":"");
        }
        // A single line, with the type size and neutral ink of the time label.
        // Compact versions shorten labels before reducing the text size.
        internal static Bitmap Paint(ReplyUsage v,int space,float dpi,bool dark){
            if(space<112*dpi)return null;
            Color label=dark?Color.FromArgb(157,162,173):Color.FromArgb(120,127,138);
            Color number=dark?Color.FromArgb(198,201,208):Color.FromArgb(82,91,103);
            Color cache=dark?Color.FromArgb(127,196,155):Color.FromArgb(38,128,83);
            using(var font=new Font("Microsoft YaHei UI",12,GraphicsUnit.Pixel))
            using(var family=font.FontFamily)
            using(var fmt=StringFormat.GenericTypographic){
                for(int mode=0;mode<3;mode++){
                    var words=new[]{Tokens(v.total)+(mode==2?"":" Token"),(mode==0?"缓存命中 ":"命中 ")+InlineMeter.Percent(v.hit),Money(v)};
                    float size=mode==2?10.6f:11.6f;
                    float gap=mode==0?17:mode==1?13:10;
                    float w=4;
                    var lengths=new float[3];
                    for(int i=0;i<3;i++)using(var shape=new GraphicsPath()){
                        shape.AddString(words[i],family,0,size,PointF.Empty,fmt);
                        lengths[i]=shape.GetBounds().Right+1;w+=lengths[i];
                    }
                    int px=(int)Math.Ceiling((w+2*gap)*dpi);
                    if(px>space)continue;
                    var bmp=new Bitmap(px,(int)Math.Ceiling(20*dpi),PixelFormat.Format32bppPArgb);
                    using(var g=Graphics.FromImage(bmp))
                    using(var separator=new SolidBrush(Color.FromArgb(145,label))){
                        g.SmoothingMode=SmoothingMode.AntiAlias;
                        g.PixelOffsetMode=PixelOffsetMode.HighQuality;
                        g.ScaleTransform(dpi,dpi);
                        float x=1;
                        for(int i=0;i<3;i++){
                            if(i>0){g.FillEllipse(separator,x+gap/2-1.15f,9,2.3f,2.3f);x+=gap;}
                            using(var shape=new GraphicsPath())
                            using(var brush=new SolidBrush(i==1&&v.hit.HasValue?cache:i==2?label:number)){
                                shape.AddString(words[i],family,0,size,PointF.Empty,fmt);
                                var bounds=shape.GetBounds();
                                using(var translate=new Matrix()){
                                    translate.Translate(x,10-bounds.Y-bounds.Height/2);shape.Transform(translate);
                                }
                                g.FillPath(brush,shape);
                            }
                            x+=lengths[i];
                        }
                    }
                    return bmp;
                }
            }
            return null;
        }
    }

    static class ReplyLayout {
        internal sealed class Anchor {
            internal Rectangle area;
            internal AutomationElement element;
            internal string clock;
            internal ReplyUsage usage;
        }
        static int Mid(Rectangle r){return r.Top+r.Height/2;}
        static Rectangle Bounds(System.Windows.Rect r){
            return r.IsEmpty?Rectangle.Empty:Rectangle.FromLTRB((int)Math.Round(r.Left),(int)Math.Round(r.Top),(int)Math.Round(r.Right),(int)Math.Round(r.Bottom));
        }
        // Only consider a short time label immediately following a row of
        // tightly spaced, equally aligned action buttons. Ignore prose, clocks
        // in the sidebar and dates in a right-hand dashboard.
        internal static bool InChat(Rectangle r,Rectangle host,Slot slot,float dpi){
            return r.Width>=19*dpi && r.Width<=102*dpi && r.Height>=8*dpi && r.Height<=35*dpi &&
                r.Top>=host.Top+46*dpi && r.Bottom<=slot.MidY-55*dpi &&
                r.Left>=slot.Left-12*dpi && r.Left<=slot.Left+310*dpi && r.Right<slot.Right-100*dpi;
        }
        internal static bool HasActions(Rectangle t,IEnumerable<Rectangle> buttons,float dpi){
            var icons=buttons.Where(b=>b.Width>=10*dpi&&b.Width<=42*dpi&&b.Height>=10*dpi&&b.Height<=42*dpi
                 && Math.Abs(Mid(b)-Mid(t))<=6*dpi&&b.Right<=t.Left+3*dpi&&b.Left>=t.Left-205*dpi)
                 .OrderByDescending(b=>b.Left);
            int count=0,last=t.Left;
            foreach(var b in icons){
                int middle=b.Left+b.Width/2;
                int step=last-middle;
                if(step<10*dpi)continue;
                if(step>43*dpi)break;
                last=middle;
                if(++count>=3)return true;
            }
            return false;
        }
        internal static string AsClock(string s){
            if(String.IsNullOrWhiteSpace(s)||s.Length>32)return null;
            DateTime time;
            return DateTime.TryParseExact(s.Trim(),new[]{"H:mm","HH:mm","h:mm tt","hh:mm tt"},CultureInfo.InvariantCulture,DateTimeStyles.AllowWhiteSpaces,out time)
                ?time.ToString("HH:mm",CultureInfo.InvariantCulture):null;
        }
        // Use both ends of the chronological sequence. When two different
        // assignments fit the same minute it is safer to leave that row blank.
        internal static void Bind(List<Anchor> anchors,ReplyUsage[] turns){
            foreach(var a in anchors)a.usage=null;
            var ordered=anchors.OrderBy(a=>a.area.Top).ToList();
            var known=new HashSet<string>(turns.Select(t=>t.Clock));
            ordered.RemoveAll(a=>!known.Contains(a.clock));
            var earliest=new int[ordered.Count];
            var latest=new int[ordered.Count];
            int j=0;
            for(int i=0;i<ordered.Count;i++){
                while(j<turns.Length && turns[j].Clock!=ordered[i].clock)j++;
                if(j==turns.Length)return;
                earliest[i]=j++;
            }
            j=turns.Length-1;
            for(int i=ordered.Count-1;i>=0;i--){
                while(j>=0 && turns[j].Clock!=ordered[i].clock)j--;
                if(j<0)return;
                latest[i]=j--;
            }
            for(int i=0;i<ordered.Count;i++)if(earliest[i]==latest[i])ordered[i].usage=turns[earliest[i]];
        }

        internal static readonly bool diagnostic=Environment.GetEnvironmentVariable("CODEX_MONITOR_CHECK_LAYOUT")=="1";
        internal static void Report(string status){
            if(!diagnostic)return;
            try{File.WriteAllText(Path.Combine(Program.Local,"ending-layout.txt"),status);}
            catch(IOException){}catch(UnauthorizedAccessException){}
        }
        internal static List<Anchor> Find(IntPtr hwnd,Rectangle window,Slot slot,float dpi,ReplyUsage[] turns){
            var root=AutomationElement.FromHandle(hwnd);
            var found=new List<Anchor>();
            if(root==null)return found;
            var watch=System.Diagnostics.Stopwatch.StartNew();
            var types=new[]{ControlType.Button,ControlType.Text,ControlType.SplitButton};
            var filter=new AndCondition(new PropertyCondition(AutomationElement.IsOffscreenProperty,false),
                new OrCondition(types.Select(t=>(Condition)new PropertyCondition(AutomationElement.ControlTypeProperty,t)).ToArray()));
            var req=new CacheRequest{TreeScope=TreeScope.Element};
            req.Add(AutomationElement.BoundingRectangleProperty);
            req.Add(AutomationElement.ControlTypeProperty);
            var buttons=new List<Rectangle>();
            var candidates=new List<Anchor>();
            using(req.Activate()){
                foreach(AutomationElement el in root.FindAll(TreeScope.Descendants,filter)){
                    var r=Bounds(el.Cached.BoundingRectangle);
                    if(r.IsEmpty||!window.IntersectsWith(r))continue;
                    if(el.Cached.ControlType!=ControlType.Text)buttons.Add(r);
                    if(InChat(r,window,slot,dpi))candidates.Add(new Anchor{area=r,element=el});
                }
            }
            int groups=0;
            foreach(var candidate in candidates){
                if(!HasActions(candidate.area,buttons,dpi))continue;
                groups++;
                candidate.clock=AsClock(candidate.element.Current.Name);
                if(candidate.clock==null||found.Any(f=>Math.Abs(Mid(f.area)-Mid(candidate.area))<5*dpi))continue;
                found.Add(candidate);
            }
            Bind(found,turns);
            Report("completed="+turns.Length+" buttons="+buttons.Count+" compact="+candidates.Count+
                " actions="+groups+" clocks="+found.Count+" bound="+found.Count(a=>a.usage!=null)+" ms="+watch.ElapsedMilliseconds);
            return found.Where(a=>a.usage!=null).OrderBy(a=>a.area.Top).ToList();
        }
        internal static List<Anchor> Follow(List<Anchor> previous,Rectangle window,Slot slot,float dpi){
            var output=new List<Anchor>();
            // Batch the three changing properties in one UIA round trip per
            // known clock. Never rescan the conversation for every scroll tick.
            var req=new CacheRequest{TreeScope=TreeScope.Element,AutomationElementMode=AutomationElementMode.None};
            req.Add(AutomationElement.IsOffscreenProperty);
            req.Add(AutomationElement.BoundingRectangleProperty);
            req.Add(AutomationElement.NameProperty);
            foreach(var a in previous){
                var props=a.element.GetUpdatedCache(req).Cached;
                if(props.IsOffscreen)continue;
                var r=Bounds(props.BoundingRectangle);
                if(!InChat(r,window,slot,dpi)||AsClock(props.Name)!=a.clock)continue;
                output.Add(new Anchor{element=a.element,clock=a.clock,usage=a.usage,area=r});
            }
            return output;
        }
    }

    sealed class ReplyFooters:IDisposable {
        class Line:MeterLayer {
            internal string stamp;
            internal void Clear(){Conceal();stamp=null;}
            internal void Render(ReplyLayout.Anchor anchor,int edge,float scale,bool dark){
                var r=anchor.area;
                int x=r.Right+(int)Math.Round(10*scale),space=edge-x;
                var p=new Point(x,r.Top+(r.Height-(int)Math.Ceiling(20*scale))/2);
                var v=anchor.usage;
                var key=v.end+"|"+v.total+"|"+v.hit+"|"+v.usd+"|"+v.missing+"|"+space+"|"+dark;
                if(visible && key==stamp){Move(p);return;}
                using(var bmp=ReplyInk.Paint(v,space,scale,dark)){
                    if(bmp==null||!Present(bmp,p)){Clear();return;}
                    stamp=key;
                }
            }
        }
        readonly Timer timer=new Timer{Interval=92};
        readonly List<Line> lines=new List<Line>();
        List<ReplyLayout.Anchor> previous=new List<ReplyLayout.Anchor>();
        IntPtr host;
        Rectangle viewport;
        Slot slot;
        int view,palette,epoch;
        float scale;
        ReplyUsage[] turns;
        long scanAt,lastTick;
        bool scanning,following,disposed;
        static long Now{get{return DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();}}
        internal ReplyFooters(){timer.Tick+=(s,e)=>Poll();}
        internal void Update(IntPtr h,Rectangle rc,Slot area,Reading data,float dpi,int theme){
            var items=data.replies;
            if(items==null||items.Length==0){Reset();return;}
            if(view!=data.view || h!=host || viewport!=rc || palette!=theme ||
                area.Left!=slot.Left || area.Right!=slot.Right || area.MidY!=slot.MidY ||
                turns==null || items.Length!=turns.Length || items[items.Length-1].end!=turns[turns.Length-1].end){
                Reset();host=h;viewport=rc;view=data.view;scale=dpi;palette=theme;
                slot=area;turns=items;timer.Start();Poll();
            }else turns=items;
        }
        void Clear(){
            foreach(var line in lines)line.Clear();
        }
        internal void Reset(){
            if(!timer.Enabled && host==IntPtr.Zero)return;
            timer.Stop();epoch++;host=IntPtr.Zero;turns=null;scanAt=0;previous=new List<ReplyLayout.Anchor>();Clear();
        }
        void Poll(){
            if(disposed||!HostWindow.Displayable(host)){Reset();return;}
            if(previous.Count>0 && Now-lastTick>900)Clear();
            if(!scanning && Now>=scanAt)Refresh(true);
            else if(previous.Count>0 && !following)Refresh(false);
        }
        async void Refresh(bool discover){
            int token=epoch;
            var h=host;var rc=viewport;var area=slot;var dpi=scale;var data=turns;var old=previous;
            if(discover)scanning=true;else following=true;
            try{
                var result=await Task.Run(()=>{
                    var anchors=discover?ReplyLayout.Find(h,rc,area,dpi,data):old;
                    return ReplyLayout.Follow(anchors,rc,area,dpi);
                });
                if(disposed||token!=epoch||(!discover && previous!=old))return;
                if(!HostWindow.Displayable(h)){Reset();return;}
                if(discover)scanAt=Now+(result.Count==0?1150:4500);
                else if(result.Count!=old.Count)scanAt=0;
                else if(result.Count>0 && result[0].area.Top!=old[0].area.Top)scanAt=Math.Min(scanAt,Now+180);
                previous=result;
                while(lines.Count<result.Count)lines.Add(new Line());
                for(int i=0;i<lines.Count;i++){
                    lines[i].FollowWindow(h);
                    if(i<result.Count)lines[i].Render(result[i],Math.Min(rc.Right-6,area.Right),dpi,palette==1);
                    else lines[i].Clear();
                }
                if(discover && ReplyLayout.diagnostic){
                    try{File.AppendAllText(Path.Combine(Program.Local,"ending-layout.txt")," drawn="+lines.Count(x=>x.stamp!=null));}
                    catch(IOException){}catch(UnauthorizedAccessException){}
                }
                lastTick=Now;
            }catch(Exception ex){
                if(!disposed&&token==epoch&&(discover||previous==old)){
                    Clear();previous=new List<ReplyLayout.Anchor>();scanAt=Now+600;
                    ReplyLayout.Report("unavailable "+ex.GetType().Name);
                }
            }finally{if(discover)scanning=false;else following=false;}
        }
        public void Dispose(){
            disposed=true;Reset();timer.Dispose();foreach(var line in lines)line.Dispose();lines.Clear();
        }
    }
}
