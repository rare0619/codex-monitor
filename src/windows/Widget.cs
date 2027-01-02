using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Diagnostics;
using System.IO;
using System.Windows.Forms;
using System.Web.Script.Serialization;

namespace CodexMonitor {
    sealed class Reading {
        internal int received;
        public int view {get;set;}
        public ReplyUsage[] replies {get;set;}
        public AgentUsage[] agents {get;set;}
        public bool prior {get;set;}
        public long at {get;set;}
        public long asOf {get;set;}
        public string source {get;set;}
        public long reset {get;set;}
        public double? left {get;set;}
        public double? budget {get;set;}
        public string state {get;set;}
        public string label {get;set;}
        public double? emptyAt {get;set;}
        public long today {get;set;}
        public double? turnRate {get;set;}
        public double? turnCacheHitPercent {get;set;}
        public long? turnInput {get;set;}
        public long? turnOutput {get;set;}
        public long turnAt {get;set;}
        public string turnState {get;set;}
    }
    sealed class Widget:Form {
        [DllImport("user32.dll")]static extern IntPtr WindowFromPoint(Point pt);
        [DllImport("user32.dll")]static extern bool SetWindowPos(IntPtr h,IntPtr after,int x,int y,int cx,int cy,uint flags);
        const int DefaultPetSize=186;
        int petSize=DefaultPetSize;
        readonly Timer motion=new Timer{Interval=40};
        readonly Stopwatch clock=Stopwatch.StartNew();
        readonly ToolStripMenuItem animated=new ToolStripMenuItem("播放动效"){Checked=true,CheckOnClick=true};
        readonly MeterLayer bubble=new MeterLayer();
        readonly SessionBubbles sessions;
        readonly byte[] artwork=Program.Resource(Crystal.Artwork);
        readonly PetMotion animation=new PetMotion();
        Crystal pet;
        bool restorePet=true,firstDraw=true;
        bool dark;
        string lastBubble;
        int lastFrame;
        protected override CreateParams CreateParams {
            get{
                var p=base.CreateParams;
                // The quota overlay lives in the tray. Apply at HWND creation,
                // including handle recreations, so no taskbar button flashes.
                const int ToolWindow=0x80,AppWindow=0x40000,Layered=0x80000,NoActivate=0x08000000;
                p.ExStyle=(p.ExStyle & ~AppWindow) | ToolWindow | Layered | NoActivate;
                return p;
            }
        }
        protected override void WndProc(ref Message m){
            if(m.Msg==0x21){m.Result=(IntPtr)3;return;}
            base.WndProc(ref m);
        }
        readonly JavaScriptSerializer serializer=new JavaScriptSerializer();
        readonly Collector worker=new Collector();
        readonly Timer timer=new Timer {Interval=650};
        readonly NotifyIcon tray=new NotifyIcon();
        readonly ToolStripMenuItem show=new ToolStripMenuItem("隐藏浮窗");
        readonly ToolStripMenuItem pin=new ToolStripMenuItem("始终置顶"){Checked=true,CheckOnClick=true};
        readonly ContextMenuStrip menu=new ContextMenuStrip();
        readonly string settings=Path.Combine(Program.Local,"widget.json");
        readonly float scale;
        readonly SpeedBar speed;
        Reading data;
        DashboardForm panel,sidePanel;
        readonly DesktopAppearance settingsTheme=new DesktopAppearance();
        string theme;
        bool opening;
        System.Threading.Tasks.Task<bool> selectTab;
        Point? origin;
        Point start;
        bool dragging,refreshing,failed,overPet;
        long lastWrite,lastMinute,retryAt,stalledSince;
        int restartDelay=2000;
        protected override bool ShowWithoutActivation {get{return true;}}
        static long Now {get{return DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();}}
        internal Widget(bool passive,HostWindow tracker=null) {
            sessions=new SessionBubbles(OpenThread);
            Text="Codex 周额度 · 白龙";
            Icon=Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            FormBorderStyle=FormBorderStyle.None;
            ShowInTaskbar=false;
            StartPosition=FormStartPosition.Manual;
            AutoScaleMode=AutoScaleMode.None;
            Cursor=Cursors.Hand;
            using(var g=CreateGraphics())scale=g.DpiX/96f;
            speed=new SpeedBar(()=>worker.CurrentReading,scale,OpenSidePanel,tracker);
            UpdateTheme();
            Point? savedPosition=null;
            try {
                if(File.Exists(settings)){
                    var saved=serializer.Deserialize<int[]>(File.ReadAllText(settings));
                    int requested=saved.Length>4?saved[4]:DefaultPetSize;
                    if(requested==138||requested==DefaultPetSize||requested==250)petSize=requested;
                    pin.Checked=saved[2]!=0;
                    // Slot 3 used to force a taskbar entry. Never restore that flag.
                    if(saved.Length>=6)animated.Checked=saved[5]!=0;
                    if(saved.Length>=7)restorePet=saved[6]!=0;
                    // Keep the lower right corner of the original quota card.
                    savedPosition=saved.Length>=5?new Point(saved[0],saved[1]):
                        new Point(saved[0]+(int)(334*scale)-Crystal.WidthAt((int)Math.Round(petSize*scale)),saved[1]+(int)((104-petSize)*scale));
                }
            } catch(Exception){}
            ResizePet(petSize);
            PlaceDefault();
            if(savedPosition.HasValue){
                var area=Screen.FromPoint(savedPosition.Value).WorkingArea;
                if(area.IntersectsWith(new Rectangle(savedPosition.Value,Size)))Location=Clamp(savedPosition.Value,area);
            }
            menu.Items.Add("刷新本机用量",null,(s,e)=>RefreshData());
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add(pin);
            pin.CheckedChanged+=(s,e)=>{PinPet(pin.Checked);SaveSettings();};
            var sizing=new ToolStripMenuItem("白龙大小");
            foreach(int d in new[]{138,DefaultPetSize,250}){
                int value=d;
                var item=new ToolStripMenuItem(d==138?"小巧":d==DefaultPetSize?"标准":"大号"){Checked=petSize==d};
                item.Click+=(s,e)=>{
                    foreach(ToolStripMenuItem k in sizing.DropDownItems)k.Checked=false;
                    item.Checked=true;ResizePet(value);SaveSettings();
                };
                sizing.DropDownItems.Add(item);
            }
            menu.Items.Add(sizing);
            menu.Items.Add(animated);
            animated.CheckedChanged+=(s,e)=>{motion.Interval=animated.Checked?40:100;firstDraw=true;SaveSettings();};
            var rate=new ToolStripMenuItem("显示对话栏用量"){Checked=speed.ActiveBar,CheckOnClick=true};
            rate.CheckedChanged+=(s,e)=>{speed.ActiveBar=rate.Checked;speed.Locked=true;speed.Save();};
            menu.Items.Add(rate);
            var footers=new ToolStripMenuItem("显示每轮回复用量"){Checked=speed.ActiveFooters,CheckOnClick=true};
            footers.CheckedChanged+=(s,e)=>{speed.ActiveFooters=footers.Checked;speed.Save();};
            menu.Items.Add(footers);
            var appearance=new ToolStripMenuItem("读数颜色");
            foreach(string label in new[]{"跟随 GPT","适合深色背景","适合浅色背景"}){
                int index=appearance.DropDownItems.Count;
                var item=new ToolStripMenuItem(label){Checked=speed.Palette==index};
                item.Click+=(s,e)=>{
                    foreach(ToolStripMenuItem i in appearance.DropDownItems)i.Checked=false;
                    item.Checked=true;speed.Palette=index;
                };
                appearance.DropDownItems.Add(item);
            }
            menu.Items.Add(appearance);
            menu.Items.Add("调整读数位置",null,(s,e)=>{rate.Checked=true;speed.Locked=false;});
            menu.Items.Add("恢复自动对齐",null,(s,e)=>{rate.Checked=true;speed.ResetLocation();});
            menu.Items.Add(show);
            show.Click+=(s,e)=>DisplayPet(!Visible);
            VisibleChanged+=(s,e)=>{
                show.Text=Visible?"隐藏浮窗":"显示浮窗";
                if(Visible){firstDraw=true;PinPet(pin.Checked);PaintPet();motion.Start();}
                else{motion.Stop();overPet=false;HideBubble();sessions.Hide();}
            };
            menu.Items.Add("还原浮窗位置",null,(s,e)=>{PlaceDefault();DisplayPet(true);});
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("退出监视器",null,(s,e)=>Close());
            ContextMenuStrip=menu;
            tray.Icon=Icon;
            tray.Text="Codex 周额度";
            tray.ContextMenuStrip=menu;
            tray.MouseClick+=(s,e)=>{if(e.Button==MouseButtons.Left)OpenSidePanel(IntPtr.Zero);};
            tray.Visible=true;
            timer.Tick+=(s,e)=>Check();
            motion.Interval=animated.Checked?40:100;
            motion.Tick+=(s,e)=>PaintPet();
            Shown+=(s,e)=>{
                if(passive&&!restorePet)Hide();
                else if(!passive){restorePet=true;SaveSettings();}
                Check();timer.Start();
            };
        }
        void PinPet(bool pinned){
            if(!Visible||!IsHandleCreated)return;
            SetWindowPos(Handle,new IntPtr(pinned?-1:-2),0,0,0,0,0x0013);
        }
        Point Clamp(Point p,Rectangle bounds){
            return new Point(Math.Max(bounds.Left,Math.Min(bounds.Right-Width,p.X)),
                Math.Max(bounds.Top,Math.Min(bounds.Bottom-Height,p.Y)));
        }
        void ResizePet(int dip){
            int pixels=(int)Math.Round(dip*scale);
            int width=Crystal.WidthAt(pixels);
            var corner=new Point(Right-width,Bottom-pixels);
            petSize=dip;
            var old=pet;
            pet=new Crystal(pixels,artwork);
            ClientSize=new Size(width,pixels);
            if(old!=null){
                old.Dispose();Location=Clamp(corner,Screen.FromPoint(corner).WorkingArea);
            }
            firstDraw=true;HideBubble();
        }
        void DisplayPet(bool value){
            restorePet=value;
            if(value){
                Location=Clamp(Location,Screen.FromRectangle(Bounds).WorkingArea);
                if(WindowState==FormWindowState.Minimized)WindowState=FormWindowState.Normal;
                Show();PinPet(pin.Checked);motion.Start();firstDraw=true;PaintPet();
            }else Hide();
            SaveSettings();
        }
        void PlaceDefault() {
            var a=Screen.PrimaryScreen.WorkingArea;
            Location=new Point(a.Right-Width-22,a.Bottom-Height-22);
        }
        void SaveSettings() {
            try{File.WriteAllText(settings,serializer.Serialize(new[]{Left,Top,pin.Checked?1:0,0,petSize,animated.Checked?1:0,restorePet?1:0}));}
            catch(IOException){}catch(UnauthorizedAccessException){}
        }
        void UpdateTheme(){
            string mode=settingsTheme.Get();
            worker.Theme(mode);
            dark=DesktopAppearance.Dark(mode);
            speed.AutoPalette=dark?1:2;
            if(mode==theme)return;
            theme=mode;
            if(panel!=null && !panel.IsDisposed)panel.SetAppearance(mode);
            if(sidePanel!=null && !sidePanel.IsDisposed)sidePanel.SetAppearance(mode);
        }
        async void OpenSidePanel(IntPtr hwnd){
            if(opening||IsDisposed)return;
            opening=true;
            try{
                // Meter clicks already have a validated foreground owner. A
                // pet/tray click can also come from outside the client.
                bool fromWidget=hwnd==IntPtr.Zero;
                if(fromWidget)hwnd=speed.PanelTarget();
                if(hwnd==IntPtr.Zero){PanelHint();return;}
                var side=new SidePanel(hwnd,scale);
                if(fromWidget && !await side.PrepareForClick()){PanelHint();return;}
                if(IsDisposed||(!fromWidget&&!side.Current))return;
                if(side.Bounds.IsEmpty){PanelHint();return;}
                if(sidePanel!=null && !sidePanel.IsDisposed){
                    if(sidePanel.Side.Handle==hwnd && sidePanel.Side.Alive){
                        if(!sidePanel.Visible)sidePanel.Show(side);
                        if(side.Current){sidePanel.BringToFront();sidePanel.Activate();}
                        return;
                    }
                    sidePanel.Close();
                }
                // A slow or inaccessible host must not hold up the local report.
                if(side.Current && (selectTab==null||selectTab.IsCompleted)){
                    long end=Now+630;
                    selectTab=System.Threading.Tasks.Task.Run<bool>(()=>{
                        try{return side.SelectExistingTab(()=>Now<end && !IsDisposed);}
                        catch(Exception){return false;}
                    });
                    var result=await System.Threading.Tasks.Task.WhenAny(selectTab,System.Threading.Tasks.Task.Delay(660));
                    if(result==selectTab && selectTab.Result){
                        // A tab restored from another launch can have an expired local URL.
                        for(int i=0;i<6 && !worker.VisibleTab && side.Current && !IsDisposed;i++)
                            await System.Threading.Tasks.Task.Delay(75);
                        if(worker.VisibleTab && worker.Running)return;
                    }
                }
                if(IsDisposed||!side.Attached||(!fromWidget&&!side.Current)||side.Bounds.IsEmpty)return;
                UpdateTheme();
                sidePanel=new DashboardForm(RefreshData,Icon,theme,side);
                sidePanel.FormClosed+=(s,e)=>worker.Dashboard(false);
                sidePanel.Show(side);
                worker.Dashboard(true);
                RefreshData();
            } catch(Exception){
                if(!IsDisposed)tray.ShowBalloonTip(3000,"用量监视器","右侧面板暂时无法加载，请稍后重试。",ToolTipIcon.Warning);
            }finally{opening=false;}
        }
        void PanelHint(){
            if(!IsDisposed)tray.ShowBalloonTip(3000,"用量监视器","请先打开或选中一个 Codex 对话窗口，再单击白龙。",ToolTipIcon.Info);
        }
        void OpenDashboard() {
            if(panel==null || panel.IsDisposed) {
                panel=new DashboardForm(RefreshData,Icon,theme);
                panel.Activated+=(s,e)=>{if(Bounds.IntersectsWith(panel.Bounds))PinPet(false);};
                panel.Deactivate+=(s,e)=>{if(!IsDisposed)PinPet(pin.Checked);};
                panel.FormClosed+=(s,e)=>{if(!IsDisposed)PinPet(pin.Checked);};
            }
            if(!panel.Visible)panel.Show();
            if(panel.WindowState==FormWindowState.Minimized)panel.WindowState=FormWindowState.Normal;
            panel.BringToFront();panel.Activate();
            RefreshData();
        }
        void RefreshData(){RefreshDataAt(clock.ElapsedMilliseconds);}
        void RefreshDataAt(long now) {
            if(!worker.Running){
                retryAt=now+restartDelay;
                restartDelay=Math.Min(60000,restartDelay*2);
            }
            try {worker.Refresh();failed=false;refreshing=true;}
            catch(Exception) {failed=true;refreshing=false;}
            firstDraw=true;
        }
        void Supervise(long now){
            if(!worker.Running){
                stalledSince=0;
                if(!failed){failed=true;refreshing=false;firstDraw=true;}
                if(now>=retryAt)RefreshDataAt(now);
                return;
            }
            // The first tick after a long sleep may precede the child's first
            // successful scan. Allow it time to resume before replacing it.
            if(worker.Stalled){
                if(stalledSince==0)stalledSince=now;
                else if(now-stalledSince>=15000){worker.StopStalled();stalledSince=0;}
                return;
            }
            stalledSince=0;
            if(worker.Ready){retryAt=0;restartDelay=2000;}
        }
        void Check() {
            if(Program.ExitWidget.WaitOne(0)){Close();return;}
            UpdateTheme();
            if(Program.HideWidget.WaitOne(0))DisplayPet(false);
            bool reconnect=Program.Reconnect.WaitOne(0);
            if(Program.ShowWidget.WaitOne(0)||(reconnect && restorePet))DisplayPet(true);
            Supervise(clock.ElapsedMilliseconds);
            if(Program.OpenPanel.WaitOne(0))OpenDashboard();
            try {
                long stamp=File.GetLastWriteTimeUtc(Program.Status).Ticks;
                if(stamp!=lastWrite && File.Exists(Program.Status)) {
                    Reading r;
                    using(var f=new FileStream(Program.Status,FileMode.Open,FileAccess.Read,FileShare.ReadWrite|FileShare.Delete))
                    using(var reader=new StreamReader(f))r=serializer.Deserialize<Reading>(reader.ReadToEnd());
                    if(r!=null && r.at>0) {
                        data=r;lastWrite=stamp;refreshing=false;
                        if(worker.Running)failed=false;
                        tray.Text="Codex · 白龙周额度";
                        if(panel!=null && !panel.IsDisposed)panel.RefreshSnapshot();
                        if(sidePanel!=null && !sidePanel.IsDisposed)sidePanel.RefreshSnapshot();
                        firstDraw=true;
                    }
                }
            }catch(IOException){}catch(ArgumentException){}catch(InvalidOperationException){}
            if(lastMinute!=Now/60000){lastMinute=Now/60000;firstDraw=true;}
        }
        protected override void OnMouseDown(MouseEventArgs e) {
            base.OnMouseDown(e);
            if(e.Button==MouseButtons.Left){HideBubble();Capture=true;origin=Cursor.Position;start=Location;dragging=false;}
        }
        protected override void OnMouseMove(MouseEventArgs e) {
            base.OnMouseMove(e);
            if(!origin.HasValue || e.Button!=MouseButtons.Left)return;
            var point=Cursor.Position;
            int dx=point.X-origin.Value.X, dy=point.Y-origin.Value.Y;
            if(!dragging && Math.Abs(dx)+Math.Abs(dy)<5)return;
            dragging=true;
            var a=Screen.FromPoint(point).WorkingArea;
            Location=new Point(Math.Max(a.Left,Math.Min(a.Right-Width,start.X+dx)),
                Math.Max(a.Top,Math.Min(a.Bottom-Height,start.Y+dy)));
        }
        protected override void OnMouseUp(MouseEventArgs e) {
            base.OnMouseUp(e);
            if(e.Button!=MouseButtons.Left || !origin.HasValue)return;
            Capture=false;origin=null;
            if(dragging)SaveSettings();else OpenSidePanel(IntPtr.Zero);
        }

        protected override void OnPaintBackground(PaintEventArgs e){}
        protected override void OnPaint(PaintEventArgs e){}
        internal static string ThreadLink(SessionNotice item){
            Guid id;
            if(item==null || !Guid.TryParseExact(item.thread,"D",out id) || id==Guid.Empty)return null;
            string link="codex://threads/"+id.ToString("D");
            if(item.host=="local")return link;
            if(item.host==null || !System.Text.RegularExpressions.Regex.IsMatch(item.host,
                @"\Aremote-wsl:[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}\z") || item.host.EndsWith("."))return null;
            return link+"?hostId="+Uri.EscapeDataString(item.host);
        }
        void OpenThread(SessionNotice item){
            var link=ThreadLink(item);
            if(link==null)return;
            try{
                using(Process.Start(new ProcessStartInfo(link){UseShellExecute=true})){}
                if(item.state!="running")worker.Acknowledge(item);
            }catch(System.ComponentModel.Win32Exception){
                tray.ShowBalloonTip(3000,"Codex 会话","暂时无法打开对话。气泡已保留，可以再次点击。",ToolTipIcon.Warning);
            }
        }
        void HideBubble(){bubble.Conceal();lastBubble=null;}
        internal bool PointsAtPet(Point point){return Bounds.Contains(point)&&WindowFromPoint(point)==Handle;}
        void PaintPet(){DrawPet(PointsAtPet(Cursor.Position));}
        internal void DrawPet(bool overSprite){DrawPet(overSprite,clock.Elapsed.TotalSeconds);}
        internal void DrawPet(bool overSprite,double t){
            if(IsDisposed||!Visible||!IsHandleCreated||pet==null||WindowState==FormWindowState.Minimized){overPet=false;HideBubble();sessions.Hide();return;}
            sessions.Update(this,worker.Notices,scale,dark,pin.Checked,animated.Checked);
            long now=Now;
            bool pointing=overSprite&&!origin.HasValue&&!menu.Visible;
            // Only the entry edge asks for a quota sample. The collector can
            // coalesce it with a recent read without blocking bubble display.
            if(pointing&&!overPet)worker.PollQuota();
            overPet=overSprite;
            float reveal=animation.Hover(pointing,t,animated.Checked);
            double? reading=Crystal.Fraction(data,now);
            double? level=animation.Level(reading,t,animated.Checked);
            bool faded=failed||Crystal.Stale(data,now);
            int signature=(int)(reveal*100)+(faded?200:0)+(level.HasValue?400:0);
            if(animated.Checked||firstDraw||signature!=lastFrame){
                using(var img=pet.Frame(level,animated.Checked?t:0,reveal,faded,reading)){
                    if(!InlineMeter.Present(Handle,img,Location))return;
                }
                firstDraw=false;lastFrame=signature;
            }
            if(reveal<.01f || origin.HasValue || menu.Visible){HideBubble();return;}
            var msg=PetMessage.Make(data,now,failed,refreshing);
            var layout=BubbleLayout.Place(Bounds,Screen.FromRectangle(Bounds).WorkingArea,scale,reveal);
            string key=msg.Key+"|"+dark+"|"+layout.onLeft+"|"+layout.tail+"|"+signature;
            bubble.FollowWindow(Handle);
            if(key!=lastBubble){
                using(var bmp=BubbleInk.Paint(msg,layout,scale,dark,reveal))
                    lastBubble=bubble.Present(bmp,layout.area.Location)?key:null;
            }else bubble.Move(layout.area.Location);
        }
        protected override void OnFormClosed(FormClosedEventArgs e) {
            timer.Stop();timer.Dispose();
            motion.Stop();motion.Dispose();sessions.Dispose();bubble.Dispose();if(pet!=null)pet.Dispose();
            tray.Visible=false;tray.Dispose();speed.Dispose();
            if(sidePanel!=null && !sidePanel.IsDisposed)sidePanel.Close();
            if(panel!=null && !panel.IsDisposed)panel.Close();
            worker.Dispose();
            menu.Dispose();
            base.OnFormClosed(e);
        }
    }
}
