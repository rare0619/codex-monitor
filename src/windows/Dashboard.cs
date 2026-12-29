using System;
using System.Drawing;
using System.IO;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace CodexMonitor {
    sealed class DashboardForm : Form {
        readonly WebView2 web=new WebView2();
        readonly Action onRefresh;
        static bool loaded;
        readonly Uri uri=new Uri(Program.Dashboard);
        readonly Timer follow=new Timer{Interval=125};
        internal readonly SidePanel Side;
        protected override bool ShowWithoutActivation{get{return Side!=null;}}
        string theme;
        bool ready;
        internal void SetAppearance(string mode) {
            if(theme==mode)return;
            theme=mode;
            bool dark=DesktopAppearance.Dark(mode);
            var fill=dark?Color.FromArgb(16,16,18):Color.White;
            BackColor=Side==null?fill:dark?Color.FromArgb(54,54,59):Color.FromArgb(221,223,228);
            ForeColor=dark?Color.White:Color.Black;
            web.DefaultBackgroundColor=fill;
            SendAppearance();
        }
        void SendAppearance(){
            if(!ready||IsDisposed||web.CoreWebView2==null)return;
            web.CoreWebView2.PostWebMessageAsJson("{\"theme\":\""+theme+"\",\"dock\":"+(Side!=null?"true":"false")+"}");
        }
        void FollowHost() {
            if(!Side.Alive){Close();return;}
            var next=Side.Bounds;
            bool attached=Side.Attached&&!next.IsEmpty;
            if(!attached){if(Visible)Hide();return;}
            if(Bounds!=next)Bounds=next;
            if(!Visible && Side.Current)Show(Side);
        }
        protected override void Dispose(bool disposing){
            if(disposing)follow.Dispose();
            base.Dispose(disposing);
        }

        internal DashboardForm(Action refresh,Icon icon,string mode,SidePanel side=null) {
            Text="Codex 用量仪表盘";
            Icon=icon;
            onRefresh=refresh;
            Side=side;
            if(side!=null){
                ShowInTaskbar=false;
                AutoScaleMode=AutoScaleMode.None;
                FormBorderStyle=FormBorderStyle.None;
                StartPosition=FormStartPosition.Manual;
                Padding=new Padding(1);
                Bounds=side.Bounds;
                follow.Tick+=(s,e)=>FollowHost();
            }else{
                StartPosition=FormStartPosition.CenterScreen;
                var area=Screen.FromPoint(Cursor.Position).WorkingArea;
                MinimumSize=new Size(540,440);
                ClientSize=new Size(Math.Min(1190,area.Width-90),Math.Min(1050,area.Height-110));
            }
            web.Dock=DockStyle.Fill;
            SetAppearance(mode);
            Controls.Add(web);
        }
        internal void RefreshSnapshot() {
            if(!IsDisposed && web.CoreWebView2!=null)web.CoreWebView2.PostWebMessageAsString("snapshot");
        }
        protected override async void OnShown(EventArgs ev) {
            base.OnShown(ev);
            if(Side!=null)follow.Start();
            try {
                if(!loaded){ CoreWebView2Environment.SetLoaderDllFolderPath(Program.Assets);loaded=true; }
                var env=await CoreWebView2Environment.CreateAsync(null,Path.Combine(Program.Local,"WebView2"));
                if(IsDisposed)return;
                await web.EnsureCoreWebView2Async(env);
                if(IsDisposed)return;
                var core=web.CoreWebView2;
                core.Settings.AreDevToolsEnabled=false;
                core.Settings.AreDefaultContextMenusEnabled=false;
                core.Settings.IsStatusBarEnabled=false;
                core.Settings.AreHostObjectsAllowed=false;
                core.Settings.IsWebMessageEnabled=true;
                core.Settings.IsZoomControlEnabled=true;
                core.NewWindowRequested+=(s,e)=>e.Handled=true;
                core.NavigationStarting+=(s,e)=>{if(!uri.Equals(new Uri(e.Uri)))e.Cancel=true;};
                core.WebMessageReceived+=(s,e)=>{
                    if(!uri.Equals(new Uri(e.Source)))return;
                    if(e.WebMessageAsJson=="\"refresh\"")onRefresh();
                    if(e.WebMessageAsJson=="\"ready\""){ready=true;SendAppearance();}
                    if(e.WebMessageAsJson=="\"collapse\"" && Side!=null)BeginInvoke(new Action(Close));
                };
                core.NavigationStarting+=(s,e)=>{ready=false;};
                web.Source=uri;
            } catch(Exception ex) {
                if(IsDisposed)return;
                web.Visible=false;
                var warning=new Label{Text="无法加载 WebView2，请检查 Windows 运行时。\r\n"+ex.GetBaseException().Message,
                    Dock=DockStyle.Fill,Padding=new Padding(20),TextAlign=ContentAlignment.MiddleCenter};
                Controls.Add(warning);
                var button=new Button{Text=Side==null?"用默认浏览器查看":"收起面板",Dock=DockStyle.Bottom,Height=46};
                button.Click+=(s,a)=>{if(Side!=null)Close();else System.Diagnostics.Process.Start(Program.Dashboard);};
                Controls.Add(button);
            }
        }
    }
}
