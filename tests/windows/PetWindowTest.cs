using System;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;
using System.Web.Script.Serialization;

namespace CodexMonitor {
    // The tests use the same native Widget and layers, with an isolated pipe and
    // directory. They never move the physical pointer or send an input event.
    static class Program {
        internal static readonly string Local=Path.GetFullPath(@"build\tests\pet-window");
        internal static readonly string Assets=Path.GetFullPath(@"build\sdk"), Dashboard=Path.Combine(Local,"dashboard.html"), Status=Path.Combine(Local,"status.json");
        internal static readonly AutoResetEvent ExitWidget=new AutoResetEvent(false),HideWidget=new AutoResetEvent(false),ShowWidget=new AutoResetEvent(false),OpenPanel=new AutoResetEvent(false);
        internal static readonly AutoResetEvent Reconnect=new AutoResetEvent(false);
        internal static byte[] Resource(string name){return File.ReadAllBytes(Path.Combine("assets",name));}
        [DllImport("user32.dll")]static extern bool SetProcessDPIAware();
        [DllImport("user32.dll")]static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")]static extern int GetWindowLongW(IntPtr h,int i);
        [DllImport("user32.dll")]static extern bool IsWindowVisible(IntPtr h);
        static void Check(bool b,string name){if(!b)throw new Exception(name);Console.WriteLine("PASS "+name);}
        static T Get<T>(Widget w,string field){return (T)typeof(Widget).GetField(field,BindingFlags.NonPublic|BindingFlags.Instance).GetValue(w);}
        static void Poll(Widget w){typeof(Widget).GetMethod("Check",BindingFlags.NonPublic|BindingFlags.Instance).Invoke(w,null);}
        static bool Shown(MeterLayer bubble){return bubble.Handle!=IntPtr.Zero && IsWindowVisible(bubble.Handle);}
        static void CheckTaskbar(Widget w,string stage){
            int ex=GetWindowLongW(w.Handle,-20);
            Check(!w.ShowInTaskbar && (ex&0x00040080)==0x80 && Get<NotifyIcon>(w,"tray").Visible,
                "tool window, no app window, tray stays visible "+stage);
        }
        static void CheckTailMotion(Widget w,ToolStripMenuItem anim,bool simulate){
            // Isolate the free curl beyond the bottom right of the glass.
            Point leaves=Point.Empty,enters=Point.Empty;
            using(var art=new Crystal(w.Height,Resource(Crystal.Artwork)))
            using(var rest=art.Frame(.61,0,0,false))
            using(var swing=art.Frame(.61,1,0,false)){
                for(int y=(int)Math.Ceiling(rest.Height*.84);y<rest.Height;y++)
                    for(int x=(int)Math.Ceiling(rest.Width*.70);x<rest.Width;x++){
                        int a=rest.GetPixel(x,y).A,b=swing.GetPixel(x,y).A;
                        if(a>160 && b==0)leaves=new Point(w.Left+x,w.Top+y);
                        if(a==0 && b>160)enters=new Point(w.Left+x,w.Top+y);
                    }
            }
            Check(!leaves.IsEmpty && !enters.IsEmpty,"tail bitmap gains and clears pixels");
            anim.Checked=true;
            w.DrawPet(false,0);
            if(!simulate)Check(w.PointsAtPet(leaves) && !w.PointsAtPet(enters),"resting tail hit and clear space");
            w.DrawPet(false,1);
            if(!simulate)Check(!w.PointsAtPet(leaves) && w.PointsAtPet(enters),"hit and pass-through follow swinging tail");
            // Changing the setting forces a new frame. Keep the time at 1 so
            // the return to the rest pose must come from the animation switch.
            anim.Checked=false;
            w.DrawPet(false,1);
            if(!simulate)Check(w.PointsAtPet(leaves) && !w.PointsAtPet(enters),"animation off restores resting tail hits");
        }
        static void WaitFor(Func<bool> ready,string reason){
            var timer=System.Diagnostics.Stopwatch.StartNew();
            while(!ready() && timer.ElapsedMilliseconds<5000){Application.DoEvents();Thread.Sleep(20);}
            Check(ready(),reason);
        }
        static void SidebarClicks(string prefs){
            // Exercise actual handlers with an off-screen test host. Never target
            // the user's desktop client or send input to their windows.
            File.WriteAllText(prefs,"[20,20,0,0,138,0,0]");
            File.WriteAllText(Dashboard,"<html><body>Test panel</body></html>");
            using(var host=new Form{StartPosition=FormStartPosition.Manual,ShowInTaskbar=false,
                 FormBorderStyle=FormBorderStyle.None,Bounds=new Rectangle(-21800,-19000,1150,770)}){
                int pid=System.Diagnostics.Process.GetCurrentProcess().Id;
                host.Show();host.Activate();Application.DoEvents();
                var tracker=new HostWindow(id=>id==pid,()=>host.Handle);
                using(var w=new Widget(true,tracker)){
                    w.Show();Application.DoEvents();
                    var flags=BindingFlags.Instance|BindingFlags.NonPublic;
                    var left=new MouseEventArgs(MouseButtons.Left,1,5,5,0);
                    Action<bool> release=drag=>{
                        typeof(Widget).GetField("origin",flags).SetValue(w,Point.Empty);
                        typeof(Widget).GetField("dragging",flags).SetValue(w,drag);
                        typeof(Widget).GetMethod("OnMouseUp",flags).Invoke(w,new object[]{left});
                    };
                    Func<DashboardForm> side=()=>Get<DashboardForm>(w,"sidePanel");
                    release(true);
                    Check(!Get<bool>(w,"opening") && side()==null && Get<DashboardForm>(w,"panel")==null,"drag does not open a window");
                    release(false);
                    WaitFor(()=>side()!=null && side().Visible,"single pet click opens the dock");
                    var dock=side();
                    Check(dock.Side.Handle==host.Handle && dock.Bounds==dock.Side.Bounds && !dock.ShowInTaskbar,"attached to the selected host");
                    release(false);
                    WaitFor(()=>!Get<bool>(w,"opening"),"second click completes");
                    Check(side()==dock && dock.Visible,"second pet click reuses the dock");
                    host.WindowState=FormWindowState.Minimized;
                    Application.DoEvents();
                    typeof(NotifyIcon).GetMethod("OnMouseClick",flags).Invoke(Get<NotifyIcon>(w,"tray"),new object[]{left});
                    WaitFor(()=>host.WindowState!=FormWindowState.Minimized && !Get<bool>(w,"opening") && dock.Visible,"tray restores minimized host");
                    Check(side()==dock && Get<DashboardForm>(w,"panel")==null,"no independent dashboard");
                    w.Close();
                }
            }
        }
        [STAThread]static int Main(string[] args){
            bool simulate=Array.IndexOf(args,"--simulate-pointer")>=0;
            SetProcessDPIAware();
            Application.EnableVisualStyles();
            const string id="44444444-1234-7890-aaaa-222222222222";
            Check(Widget.ThreadLink(new SessionNotice{thread=id,host="local"})=="codex://threads/"+id,"Windows thread link");
            Check(Widget.ThreadLink(new SessionNotice{thread=id,host="remote-wsl:Example-Linux"})==
                "codex://threads/"+id+"?hostId=remote-wsl%3AExample-Linux","WSL thread link");
            Check(Widget.ThreadLink(new SessionNotice{thread=id,host="other"})==null &&
                Widget.ThreadLink(new SessionNotice{thread="invalid",host="local"})==null,"reject ambiguous targets");
            Directory.CreateDirectory(Local);
            var area=Screen.PrimaryScreen.WorkingArea;
            var now=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            string prefs=Path.Combine(Local,"widget.json");
            if(Array.IndexOf(args,"--sidebar-only")>=0){
                try{SidebarClicks(prefs);return 0;}
                catch(Exception ex){Console.WriteLine(ex);return 2;}
            }
            var serializer=new JavaScriptSerializer();
            var agents=new[]{
                new {label="主代理",input=100,output=20,cached=(long?)75,total=120,hit=(double?)75,usd=(double?)0.01,missing=0},
                new {label="review",input=40,output=10,cached=(long?)null,total=50,hit=(double?)null,usd=(double?)null,missing=1}
            };
            File.WriteAllText(Status,serializer.Serialize(new {at=now,asOf=now,left=61,reset=now+86400000,state="ok",source="account",
                budget=61.0,emptyAt=(double?)null,agents,turnInput=140,turnOutput=30,
                replies=new[]{new {end=now,total=170,agents}}}));
            File.WriteAllText(prefs,serializer.Serialize(new[]{area.Left+area.Width/3,area.Top+area.Height/2,1,1}));
            var active=GetForegroundWindow();
            try{
                using(var w=new Widget(false))try{
                    w.Show();
                    Application.DoEvents();
                    Poll(w);
                    var motion=Get<System.Windows.Forms.Timer>(w,"motion");
                    var bubble=Get<MeterLayer>(w,"bubble");
                    int style=GetWindowLongW(w.Handle,-20);
                    Check(w.Visible && area.Contains(w.Bounds) && motion.Enabled,"visible after legacy migration");
                    Check((style&0x08080008)==0x08080008,"non-activating layered and pinned");
                    CheckTaskbar(w,"after loading old taskbar preference");
                    var menu=w.ContextMenuStrip;
                    Check(menu!=null && Get<NotifyIcon>(w,"tray").ContextMenuStrip==menu,"pet and tray share the menu");
                    foreach(ToolStripItem command in menu.Items)
                        if(command.Text=="打开用量仪表盘")throw new Exception("redundant dashboard command");
                    Check(menu.Items[0].Text=="刷新本机用量","refresh is the first action");
                    var current=Get<Reading>(w,"data");
                    Check(current!=null && current.left==61 && current.source=="account","account status including null forecast");
                    Check(current.agents.Length==2 && current.agents[1].label=="review" &&
                        current.agents[1].cached==null && current.turnInput==140 && current.turnOutput==30 &&
                        current.replies[0].agents[0].input==100 && current.replies[0].total==170,
                        "main and child rows deserialize beside both existing aggregate readings");
                    Check(w.Width==Crystal.WidthAt(w.Height),"sprite proportions");
                    Func<double,double,Point> at=(x,y)=>new Point(w.Left+(int)(w.Width*x),w.Top+(int)(w.Height*y));
                    Point point=at(.45,.65),shoe1=at(.75,.267),shoe2=at(.852,.333);
                    Point tail=at(.85,.55),tip=at(.742,.882);
                    Point loop=at(.707,.89),outer=at(.672,.924);
                    Point air=at(.955,.37);
                    Point corner=new Point(w.Left+1,w.Top+1);
                    var anim=Get<ToolStripMenuItem>(w,"animated");
                    anim.Checked=false;
                    w.DrawPet(false,0);
                    // Allow Windows to publish the new layered hit region.
                    for(int i=0;!simulate&&i<30&&!w.PointsAtPet(point);i++){
                        Application.DoEvents();
                        Thread.Sleep(20);
                    }
                    w.DrawPet(false,0);
                    if(simulate){
                        Console.WriteLine("Simulated hover, no physical WindowFromPoint assertion");
                        using(var art=new Crystal(w.Height,Resource(Crystal.Artwork)))using(var b=art.Frame(.61,0,0,false)){
                            Check(b.GetPixel(point.X-w.Left,point.Y-w.Top).A>220,"crystal opaque");
                            Check(b.Size==w.ClientSize,"native bitmap and window dimensions agree");
                            Check(b.GetPixel(1,1).A==0,"clear corners");
                            Check(b.GetPixel(shoe1.X-w.Left,shoe1.Y-w.Top).A>180 && b.GetPixel(shoe2.X-w.Left,shoe2.Y-w.Top).A>180,"two shoes");
                            Check(b.GetPixel(tail.X-w.Left,tail.Y-w.Top).A>200,"tail base");
                            Check(b.GetPixel(tip.X-w.Left,tip.Y-w.Top).A>90,"curled tip");
                            Check(b.GetPixel(outer.X-w.Left,outer.Y-w.Top).A>180,"extended tail");
                            Check(b.GetPixel(loop.X-w.Left,loop.Y-w.Top).A==0,"clear curl");
                            Check(b.GetPixel(air.X-w.Left,air.Y-w.Top).A==0,"clear desktop at right");
                        }
                    }else{
                        Check(w.PointsAtPet(point),"crystal is a hit target");
                        Check(w.PointsAtPet(shoe1)&&w.PointsAtPet(shoe2),"both shoes are hit targets");
                        Check(!w.PointsAtPet(corner),"transparent margin passes through");
                        Check(w.PointsAtPet(tail),"tail is a hit target");
                        Check(w.PointsAtPet(tip)&&w.PointsAtPet(outer),"extended tail and curled tip are hit targets");
                        Check(!w.PointsAtPet(loop),"opening inside curl passes through");
                        Check(!w.PointsAtPet(air),"clear edge passes through");
                    }
                    CheckTailMotion(w,anim,simulate);
                    anim.Checked=true;
                    Action inside=()=>w.DrawPet(simulate||w.PointsAtPet(point));
                    Action outside=()=>w.DrawPet(!simulate&&w.PointsAtPet(corner));
                    outside();Thread.Sleep(140);outside();
                    Check(!Shown(bubble),"no text over transparent margin");
                    var worker=Get<Collector>(w,"worker");
                    int before=worker.QuotaPolls;
                    inside();Thread.Sleep(215);inside();
                    Check(worker.QuotaPolls==before+1,"one quota poll per hover, independent of animation frames");
                    Check(Shown(bubble) && (GetWindowLongW(bubble.Handle,-20)&0x08000020)==0x08000020,"hover shows click-through speech");
                    var currentWindow=GetForegroundWindow();
                    Check(currentWindow!=w.Handle && currentWindow!=bubble.Handle,"neither the pet nor the bubble owns foreground focus");
                    Check(currentWindow==active,"foreground window unchanged during test");
                    outside();Thread.Sleep(155);outside();
                    Check(!Shown(bubble),"leave hides speech");
                    anim.Checked=false;inside();
                    inside();
                    Check(worker.QuotaPolls==before+2,"new hover polls once with motion disabled");
                    Check(Shown(bubble) && motion.Interval==100,"animation off, hover instant");
                    HideWidget.Set();Poll(w);
                    Check(!w.Visible && !motion.Enabled && !Shown(bubble),"hidden stops drawing");
                    int starts=worker.Starts;
                    worker.Running=false;
                    Reconnect.Set();Poll(w);
                    Check(!w.Visible && !motion.Enabled && worker.Starts==starts+1,"reconnect restores a missing collector without unhiding the pet");
                    Reconnect.Set();Poll(w);
                    Check(worker.Starts==starts+1 && !w.Visible,"repeated connection does not duplicate a running collector");
                    ShowWidget.Set();Poll(w);
                    Check(w.Visible && motion.Enabled,"show resumes");
                    var location=w.Location;
                    w.Hide();Reconnect.Set();Poll(w);
                    Check(w.Visible && w.Location==location && motion.Enabled,"lost visible window restored on reconnect");
                    var supervise=typeof(Widget).GetMethod("Supervise",BindingFlags.NonPublic|BindingFlags.Instance);
                    Action<long> tick=ms=>supervise.Invoke(w,new object[]{ms});
                    worker.Stalled=true;
                    tick(10000);tick(19000);
                    Check(worker.Running,"give the collector time to wake up");
                    worker.Stalled=false;tick(23000);
                    worker.Stalled=true;tick(25000);tick(40001);tick(41000);
                    Check(worker.Starts==starts+2 && worker.Running,"a stalled worker is replaced");
                    worker.Running=false;tick(41100);
                    Check(worker.Starts==starts+2,"rapid failure backs off");
                    tick(44000);
                    Check(worker.Starts==starts+3,"retry after backoff");
                    worker.Ready=true;tick(44100);
                    CheckTaskbar(w,"after hide/show");
                    var s=serializer.Deserialize<int[]>(File.ReadAllText(prefs));
                    Check(s.Length==7&&s[3]==0&&s[4]==186&&s[5]==0&&s[6]==1,"settings remembered");
                    var sizes=Get<ContextMenuStrip>(w,"menu").Items;
                    foreach(ToolStripItem item in sizes)if(item.Text=="白龙大小"){
                        var opts=((ToolStripMenuItem)item).DropDownItems;
                        int old=w.Width;
                        opts[0].PerformClick();outside();
                        Check(w.Width<old && area.Contains(w.Bounds),"small");
                        opts[2].PerformClick();outside();
                        Check(w.Width>old && area.Contains(w.Bounds),"large");
                    }
                    CheckTaskbar(w,"after resize");
                    SessionTest.Run(w,simulate);
                    HideWidget.Set();Poll(w);
                }finally{w.Close();}
                using(var w=new Widget(true))try{
                    w.Show();Application.DoEvents();
                    Check(!w.Visible&&!Get<System.Windows.Forms.Timer>(w,"motion").Enabled,"startup respects hidden preference");
                }finally{w.Close();}
                File.Delete(prefs);
                using(var w=new Widget(true))try{
                    w.Show();Application.DoEvents();
                    Check(w.Visible && Get<Collector>(w,"worker").Running,"fresh install starts visibly without a switch");
                }finally{w.Close();}
                if(!simulate)SidebarClicks(prefs);
                return 0;
            }catch(Exception e){Console.WriteLine(e);return 2;}
        }
    }
    sealed class Collector:IDisposable{
        internal int QuotaPolls;
        internal void PollQuota(){QuotaPolls++;}
        internal SessionNotice[] Notices{get{return null;}}
        internal void Acknowledge(SessionNotice item){}
        internal int Starts;
        internal bool Running,Ready,Stalled;
        internal void StopStalled(){Running=Stalled=false;}
        internal bool VisibleTab{get{return false;}}
        internal Reading CurrentReading{get{return new Reading{received=Environment.TickCount};}}
        internal void Theme(string t){}
        internal void Refresh(){if(!Running){Starts++;Running=true;Ready=true;}}
        internal void Dashboard(bool b){}
        public void Dispose(){}
    }
}
