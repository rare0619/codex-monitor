using System;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.WinForms;

namespace CodexMonitor {
    class Reading {
        public int view{get;set;} public bool prior{get;set;}
        public ReplyUsage[] replies{get;set;}
        public AgentUsage[] agents{get;set;}
        public long? turnInput{get;set;} public long? turnOutput{get;set;}
        public double? turnCacheHitPercent{get;set;} public double? turnRate{get;set;}
    }
    static class Program {
        internal static string Local=Path.GetFullPath(@"build\tests\sidepanel");
        internal static string Assets=Path.GetFullPath(@"build\sdk");
        internal static string Dashboard=Path.Combine(Local,"fixture.html");
        static void Check(bool ok,string k){if(!ok)throw new Exception(k);}
        static void Geometry(){
            foreach(float dpi in new[]{1f,1.25f,1.5f,2f}){
                foreach(int w in new[]{350,280,100,64}){
                    var r=InlineMeter.RateBounds(w,dpi);
                    var icon=w==350?85:w==280?77:12;
                    var input=w==350?183:w==280?171:w+8;
                    Check(r.Contains((int)(icon*dpi),(int)(12*dpi)) && r.Right<=(input-7)*dpi && r.Left>=(w<280?0:55)*dpi,"rate bounds");
                }
                foreach(int w in new[]{330,680,950,1550,2300}){
                    var host=new Rectangle(-2100,250,(int)(w*dpi),(int)(610*dpi));
                    var panel=SidePanel.Placement(host,dpi);
                    Check(host.Contains(panel) && panel.Right<host.Right && panel.Right>host.Right-10*dpi && panel.Top>host.Top+35*dpi,"side bounds");
                    Check(!SidePanel.InHeader(host,new Rectangle(panel.X,panel.Bottom-60,120,32),dpi),"no result row targeting");
                }
            }
            var narrow=new Rectangle(0,0,356,590);
            var compact=new[]{new Rectangle(20,536,27,24),new Rectangle(57,536,118,24),new Rectangle(300,536,24,24)};
            Check(ComposerLayout.Choose(narrow,new Rectangle[0],compact,1f,new[]{compact[2]}).HasValue,"small composer");
            Check(!ComposerLayout.Choose(narrow,new Rectangle[0],compact,1f).HasValue,"no settings toolbar");
            Check(DesktopAppearance.Read(new StringReader("[tui]\nappearanceTheme='dark'\n[desktop]\nappearanceTheme = \"light\" # ok"))=="light","desktop section");
            Check(DesktopAppearance.Read(new StringReader("desktop.appearanceTheme='dark'"))=="dark","dotted");
            Check(DesktopAppearance.Read(new StringReader("[other]\nappearanceTheme = \"dark\""))=="system","ignore unrelated");
            Check(DesktopAppearance.Read(new StringReader("[desktop]\nappearanceTheme = 'auto'"))=="system","fallback");
            Console.WriteLine("OK 16 hitboxes, 20 dock geometries, 4 config cases");
        }
        static void Clicks(){
            int count=0;
            using(var t=new RateTarget(()=>count++)){
                Check(!typeof(Control).IsAssignableFrom(t.GetType()),"no hit-test window");
                var pos=new Point(-25000,-20000);
                var rate=new Point(pos.X+59,pos.Y+10);
                var outside=new Point(pos.X+112,pos.Y+10);
                t.Place(pos,100,1f,new IntPtr(123));
                t.Sample(rate,false,0);t.Sample(rate,true,10);t.Sample(rate,false,40);
                Check(count==0,"single");
                t.Sample(outside,true,55);t.Sample(outside,false,85);
                Check(count==0,"outside");
                t.Sample(rate,false,100);t.Sample(rate,true,110);t.Sample(rate,false,145);
                t.Sample(rate,true,190);t.Sample(rate,false,215);
                Check(count==1,"double");
                t.Sample(rate,true,290);t.Sample(rate,false,320);
                t.Sample(rate,true,350+SystemInformation.DoubleClickTime);t.Sample(rate,false,405+SystemInformation.DoubleClickTime);
                Check(count==1,"slow");
                t.Hide();t.Sample(rate,true,450);t.Sample(rate,false,470);Check(count==1,"hidden");
                var slot=new Slot(150,562,424,30,838,550);
                var where=slot.Place(new Rectangle(0,0,890,622),new Size(350,24),new Point(80,496),1f);
                Check(where.X>=150 && where.X+350<=574 && where.Y>550,"no edit or tool overlap");
            }
            Console.WriteLine("OK no hit window, passive single/double, outside, slow, hidden, stale manual placement");
        }
        [DllImport("user32.dll")]static extern bool IsWindowEnabled(IntPtr h);
        [DllImport("user32.dll")]static extern bool IsWindowVisible(IntPtr h);
        [DllImport("user32.dll")]static extern int GetWindowLong(IntPtr h,int n);
        [DllImport("user32.dll")]static extern IntPtr GetFocus();
        [DllImport("user32.dll")]static extern IntPtr WindowFromPoint(Point pt);
        [DllImport("user32.dll")]static extern IntPtr SendMessage(IntPtr h,uint msg,IntPtr wp,IntPtr lp);
        static void PassThrough(Form host){
            using(var edit=new TextBox{Bounds=new Rectangle(50,150,400,80),Multiline=true})
            using(var other=new TextBox{Bounds=new Rectangle(50,270,300,30)})
            using(var speed=new SpeedBar(()=>null,1f,hwnd=>{})){
                // Confine this test to our own offscreen host and controls.
                ((Timer)typeof(SpeedBar).GetField("follow",BindingFlags.Instance|BindingFlags.NonPublic).GetValue(speed)).Stop();
                speed.AutoPalette=2;host.Controls.Add(edit);host.Controls.Add(other);
                edit.Focus();Check(GetFocus()==edit.Handle,"initial edit focus");
                var pos=edit.PointToScreen(Point.Empty);
                speed.EnsureLayer();
                Check(GetFocus()==edit.Handle,"handle creation must not steal focus");
                using(var bmp=InlineMeter.Paint(new Reading{turnRate=33.2},1f,350,2,false)){
                    Check(speed.Present(bmp,pos),"native painting");
                    Check(!IsWindowEnabled(speed.Handle),"disabled");
                    var flags=GetWindowLong(speed.Handle,-20);
                    Check((flags&0x08080020)==0x08080020,"WS_EX_LAYERED/TRANSPARENT/NOACTIVATE");
                    Check(SendMessage(speed.Handle,0x84,IntPtr.Zero,IntPtr.Zero).ToInt32()==-1,"transparent hit test");
                    Check(SendMessage(speed.Handle,0x21,IntPtr.Zero,IntPtr.Zero).ToInt32()==3,"no mouse activation");
                    Check(GetFocus()==edit.Handle,"show must not steal focus");
                    other.Focus();Check(GetFocus()==other.Handle,"focus changed to second control");
                    IntPtr hit=WindowFromPoint(new Point(pos.X+94,pos.Y+11));
                    Check(hit==edit.Handle,"hit target should be edit behind rate, got "+(hit==IntPtr.Zero?"none":hit==speed.Handle?"meter":"other"));
                    // Test messages are sent exclusively to the edit control created here.
                    SendMessage(edit.Handle,0x201,(IntPtr)1,(IntPtr)(11*65536+94));
                    SendMessage(edit.Handle,0x202,IntPtr.Zero,(IntPtr)(11*65536+94));
                    Check(GetFocus()==edit.Handle,"click must restore keyboard focus");
                    using(var hover=InlineMeter.Paint(new Reading{turnRate=45.6,turnCacheHitPercent=99.9,turnInput=10200,turnOutput=822},1f,100,2,false,false,true,93)){
                        Check(speed.Present(hover,new Point(pos.X-50,pos.Y-71)),"hover expands");
                        Check(GetFocus()==edit.Handle,"hover must not steal focus");
                        Check(WindowFromPoint(new Point(pos.X+94,pos.Y+11))==edit.Handle,"expanded surface click through");
                    }
                    using(var tip=new AgentTip()){
                        var target=new Rectangle(pos.X,pos.Y+170,350,24);
                        var client=host.RectangleToScreen(host.ClientRectangle);
                        var rows=ReplyTest.Agents();
                        tip.ShowAt(host.Handle,client,target,1,false,rows,42,false);
                        Check(IsWindowVisible(tip.Handle) && !IsWindowEnabled(tip.Handle),"agent details are visible and disabled");
                        Check((GetWindowLong(tip.Handle,-20)&0x080800a0)==0x080800a0,"agent details use a click-through tool window");
                        Check(GetFocus()==edit.Handle && WindowFromPoint(new Point(pos.X+94,pos.Y+20))==edit.Handle,"agent details preserve input and focus");
                        tip.Update(host.Handle,client,target,1,false,rows,42);
                        Check(!IsWindowVisible(tip.Handle),"leaving agent row hides details");
                    }
                    for(int i=0;i<3;i++){
                        Check(speed.Present(bmp,new Point(pos.X+i,pos.Y)),"native update");
                        Check(GetFocus()==edit.Handle,"redraw must not steal focus");
                        SendMessage(edit.Handle,0x102,(IntPtr)('a'+i),IntPtr.Zero);
                    }
                    Check(edit.Text=="abc","typing into test edit behind layer");
                    speed.HideMeter();Check(GetFocus()==edit.Handle,"hide must not steal focus");
                    speed.Locked=false;
                    Check(speed.Present(bmp,pos) && GetFocus()==edit.Handle,"manual placement must not activate layer");
                    speed.Locked=true;
                    Check(speed.Present(bmp,pos) && GetFocus()==edit.Handle,"relock keeps focus");
                    Check(!IsWindowEnabled(speed.Handle),"disabled after manual placement");
                }
            }
            Console.WriteLine("OK Windows hit testing, click refocus, text, creation, updates, hide, manual placement and relock");
        }
        // Exercise the WebView2 host protocol with an isolated local page. No
        // usage database, account, development server or dashboard export.
        static void WriteFixture(){
            File.WriteAllText(Dashboard,@"<!doctype html><meta charset='utf-8'>
<button id='dockClose' hidden>Close</button>
<script>
const closeButton = document.getElementById('dockClose');
const bridge = window.chrome.webview;
bridge.addEventListener('message', e => {
    document.documentElement.dataset.theme = e.data.theme;
    closeButton.hidden = !e.data.dock;
});
closeButton.addEventListener('click', () => bridge.postMessage('collapse'));
document.addEventListener('keydown', e => {
    if (e.key === 'Escape') bridge.postMessage('collapse');
});
bridge.postMessage('ready');
</script>");
        }
        [STAThread] static int Main(string[] args){
            Application.EnableVisualStyles();
            Directory.CreateDirectory(Local);
            Geometry();Clicks();ReplyTest.Match();
            if(Array.IndexOf(args,"--simulate-pointer")>=0){
                Console.WriteLine("Skipped interactive focus, UI Automation and WebView2 tests.");
                return 0;
            }
            WriteFixture();
            var result=1;
            using(var host=new Form{FormBorderStyle=FormBorderStyle.None,ShowInTaskbar=false,StartPosition=FormStartPosition.Manual,
                 Bounds=new Rectangle(-22000,-20000,1200,850)}){
                host.Shown+=async(s,e)=>{
                    try{PassThrough(host);BackgroundTest.CheckStack(host);await ReplyTest.Accessibility(host);await TestWebView(host);await ReplyTest.BrowserAccessibility(host);result=0;}
                    catch(Exception ex){Console.Error.WriteLine(ex.ToString());}
                    finally{host.Close();}
                };
                Application.Run(host);
            }
            return result;
        }
        static async Task TestWebView(Form host){
            var side=new SidePanel(host.Handle,1f);
            for(int run=0;run<2;run++){
                using(var dialog=new DashboardForm(()=>{},null,run==0?"dark":"light",side)){
                    dialog.Show(side);
                    Check(!dialog.ShowInTaskbar && dialog.Bounds==side.Bounds,"attached side");
                    var web=dialog.Controls.OfType<WebView2>().Single();
                    int attempt=0;
                    while(web.CoreWebView2==null || await web.CoreWebView2.ExecuteScriptAsync("!!document.documentElement.dataset.theme")!="true"){
                        await Task.Delay(125);
                        if(++attempt>125)throw new Exception("WebView2 timeout "+String.Join(" ",dialog.Controls.OfType<Label>().Select(l=>l.Text)));
                    }
                    Check(await web.CoreWebView2.ExecuteScriptAsync("!document.querySelector('#dockClose').hidden")=="true","close affordance");
                    Check(await web.CoreWebView2.ExecuteScriptAsync("document.documentElement.dataset.theme")==(run==0?"\"dark\"":"\"light\""),"initial theme");
                    host.Bounds=new Rectangle(-21800+run*20,-19000,910,660);
                    await Task.Delay(350);
                    Check(dialog.Bounds==side.Bounds,"follow resize "+dialog.Bounds+" "+side.Bounds);
                    dialog.SetAppearance(run==0?"light":"dark");await Task.Delay(130);
                    Check(await web.CoreWebView2.ExecuteScriptAsync("document.documentElement.dataset.theme")==(run==0?"\"light\"":"\"dark\""),"theme changed");
                    await web.CoreWebView2.ExecuteScriptAsync(run==0?"document.querySelector('#dockClose').click()":"document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}))");
                    await Task.Delay(260);
                    Check(dialog.IsDisposed,"close");
                    Console.WriteLine("OK WebView2 dock #{0} theme, move, resize, close",run+1);
                }
            }
        }
    }
}
