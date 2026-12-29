using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace CodexMonitor {
    sealed class SessionNotice {
        public string thread {get;set;}
        public string turn {get;set;}
        public string title {get;set;}
        public string host {get;set;}
        public string state {get;set;}
        public long start {get;set;}
    }

    // Only area is in screen coordinates. All paint and hit regions are local.
    sealed class SessionLayout {
        internal const int Limit=5,Previous=-2,Next=-3;
        internal Rectangle area,previous,next,pager;
        internal Rectangle[] rows=new Rectangle[0];
        internal int first,page,pages,tail;
        internal float scale;
        internal bool above;
        internal int Hit(Point p){
            if(previous.Contains(p))return Previous;
            if(next.Contains(p))return Next;
            for(int i=0;i<rows.Length;i++)if(rows[i].Contains(p))return first+i;
            return -1;
        }
        internal static SessionLayout Place(Rectangle pet,Rectangle screen,float scale,int count,int page){
            var a=new SessionLayout();
            if(count<=0 || screen.Width<1 || screen.Height<1)return a;
            const int width=222,pitch=40,tip=8,bar=30;
            float s=scale*Math.Max(.9f,Math.Min(1.12f,(float)Math.Sqrt(pet.Height/(186f*scale))));
            s=Math.Min(s,screen.Width/(float)width);
            int head=pet.Left+(int)Math.Round(pet.Width*.32);
            int w=(int)Math.Round(width*s);
            int x=Math.Max(screen.Left,Math.Min(screen.Right-w,head-w/2));
            int top=pet.Top,bottom=pet.Bottom;
            // Reserve the full footprint of the quota speech layer, including
            // its slide-in, so hovering never makes the session list jump.
            var quota=Rectangle.Union(BubbleLayout.Place(pet,screen,scale,0).area,
                                      BubbleLayout.Place(pet,screen,scale,1).area);
            if(x<quota.Right && x+w>quota.Left){
                top=Math.Min(top,quota.Top);
                bottom=Math.Max(bottom,quota.Bottom);
            }
            int up=top-screen.Top,down=screen.Bottom-bottom;
            int target=tip+Math.Min(count,3)*pitch+(count>3?bar:0);
            a.above=up>=target*s || up>=down;
            int room=Math.Max(1,a.above?up:down);
            int minimum=tip+pitch+(count>1?bar:0);
            // At high DPI the pet can fill the height of a small display.
            // Prefer a clear strip beside it over shrinking text to a few pixels.
            int left=Math.Min(pet.Left,quota.Left)-screen.Left;
            int right=screen.Right-Math.Max(pet.Right,quota.Right);
            bool beside=room<minimum*s*.75f && Math.Max(left,right)>=width*s*.75f;
            if(beside){
                room=screen.Height;
                s=Math.Min(s,Math.Max(left,right)/(float)width);
            }else if(room<minimum*.6f)room=Math.Min(screen.Height,(int)Math.Ceiling(minimum*.6f));
            s=Math.Min(s,room/(float)minimum);
            a.scale=s;
            Func<int,int> px=v=>(int)Math.Round(v*s);
            int units=(int)Math.Floor(room/s+.0001);
            bool paged=count>Limit || count>(units-tip)/pitch;
            int capacity=Math.Max(1,Math.Min(Limit,(units-tip-(paged?bar:0))/pitch));
            a.pages=1+(count-1)/capacity;
            a.page=Math.Max(0,Math.Min(page,a.pages-1));
            a.first=a.page*capacity;
            int n=Math.Min(count-a.first,capacity);
            int h=Math.Max(1,px(n*pitch+tip+(paged?bar:0)));
            w=Math.Max(1,px(width));
            x=Math.Max(screen.Left,Math.Min(screen.Right-w,head-w/2));
            int y=Math.Max(screen.Top,Math.Min(screen.Bottom-h,a.above?top-h:bottom));
            if(beside){
                x=left>=right?screen.Left+left-w:screen.Right-right;
                y=Math.Max(screen.Top,Math.Min(screen.Bottom-h,pet.Top));
            }
            a.area=new Rectangle(x,y,w,h);
            a.tail=beside?0:Math.Max(px(30),Math.Min(w-px(30),head-x));
            a.rows=new Rectangle[n];
            int offset=a.above?(paged?bar:0):tip;
            for(int i=0;i<n;i++){
                int t=offset+i*pitch;
                a.rows[i]=Rectangle.FromLTRB(px(3),px(t+3),w-px(3),px(t+36));
            }
            if(paged){
                int t=a.above?0:tip+n*pitch;
                a.pager=Rectangle.FromLTRB(px(52),px(t+2),w-px(52),px(t+27));
                a.previous=new Rectangle(a.pager.Left,a.pager.Top,px(33),a.pager.Height);
                a.next=new Rectangle(a.pager.Right-px(33),a.pager.Top,px(33),a.pager.Height);
            }
            return a;
        }
    }

    // One owned layered popup. Empty space between speech bubbles has zero
    // alpha, so Windows passes those clicks to whatever is behind the pet.
    sealed class SessionBubbles:NativeWindow,IDisposable {
        [DllImport("user32.dll")]static extern bool SetWindowPos(IntPtr h,IntPtr after,int x,int y,int cx,int cy,uint flags);
        [DllImport("user32.dll")]static extern bool ShowWindow(IntPtr h,int command);
        readonly Action<SessionNotice> onClick;
        readonly string[] titles=new string[SessionLayout.Limit],states=new string[SessionLayout.Limit];
        internal SessionLayout Layout {get;private set;}
        SessionNotice[] items;
        IntPtr ownerHandle;
        Rectangle pet,screen;
        float dpi;
        bool visible,pinned,dark,disposed;
        int page,pressed=-1,lastFrame=-1;
        string pressedHost,pressedThread,pressedTurn;
        Bitmap background;

        internal SessionBubbles(Action<SessionNotice> onClick){this.onClick=onClick;}
        internal void Update(Form owner,SessionNotice[] notices,float scale,bool dark,bool pinned,bool animated){
            if(disposed)return;
            if(owner==null || owner.IsDisposed || !owner.IsHandleCreated || !owner.Visible ||
                owner.WindowState==FormWindowState.Minimized || notices==null || notices.Length==0){
                Hide();return;
            }
            if(Handle==IntPtr.Zero || ownerHandle!=owner.Handle){
                if(Handle!=IntPtr.Zero)DestroyHandle();
                ownerHandle=owner.Handle;
                CreateHandle(new CreateParams{Caption="Codex · 会话进度",Parent=ownerHandle,
                    Style=unchecked((int)0x80000000),ExStyle=0x08080080,Width=1,Height=1});
                visible=false;
            }
            Rectangle bounds=owner.Bounds,work=Screen.FromRectangle(bounds).WorkingArea;
            bool moved=pet!=bounds || screen!=work || scale!=dpi,dirty=false;
            if(moved || Layout==null || items==null || notices.Length!=items.Length || page!=Layout.page){
                pet=bounds;screen=work;dpi=scale;
                var next=SessionLayout.Place(bounds,work,scale,notices.Length,page);
                dirty|=Layout==null || Layout.area.Size!=next.area.Size || Layout.scale!=next.scale ||
                    Layout.above!=next.above || Layout.tail!=next.tail || Layout.pages!=next.pages || Layout.page!=next.page;
                Layout=next;page=next.page;
            }
            items=notices;
            bool running=false;
            for(int i=0;i<Layout.rows.Length;i++){
                var item=notices[Layout.first+i];
                running|=item.state=="running";
                dirty|=titles[i]!=item.title || states[i]!=item.state;
                titles[i]=item.title;states[i]=item.state;
            }
            int frame=animated&&running?(Environment.TickCount&int.MaxValue)/100%12:0;
            if(dirty || background==null || this.dark!=dark){
                if(background!=null)background.Dispose();
                background=PaintBase(Layout,items,dark);
                this.dark=dark;lastFrame=-1;
            }
            if(!visible || lastFrame!=frame){
                // Keep the text, shadows and all settled rows cached. During
                // execution only the small progress arcs need new drawing.
                bool ok;
                if(running)using(var image=(Bitmap)background.Clone()){
                    Progress(image,Layout,items,dark,frame);
                    ok=InlineMeter.Present(Handle,image,Layout.area.Location);
                }else ok=InlineMeter.Present(Handle,background,Layout.area.Location);
                if(!ok){Hide();return;}
                lastFrame=frame;
            }
            if(!visible || moved || pinned!=this.pinned){
                const uint noSize=1,noOrder=4,noActivate=16,show=64,noOwnerOrder=512;
                uint flags=noSize|noActivate|show|noOwnerOrder;
                if(visible && pinned==this.pinned)flags|=noOrder;
                visible=SetWindowPos(Handle,new IntPtr(pinned?-1:-2),Layout.area.Left,Layout.area.Top,0,0,flags);
                this.pinned=pinned;
            }
        }
        void ChangePage(int step){
            if(Layout==null || Layout.pages<2)return;
            page=(Layout.page+step+Layout.pages)%Layout.pages;
            pressed=-1;
        }
        protected override void WndProc(ref Message m){
            if(m.Msg==0x21){m.Result=(IntPtr)3;return;} // MA_NOACTIVATE
            if(visible && Layout!=null){
                if(m.Msg==0x20){Cursor.Current=Cursors.Hand;m.Result=(IntPtr)1;return;}
                if(m.Msg==0x20a){ChangePage((m.WParam.ToInt64()>>16 & 0x8000)!=0?1:-1);return;}
                if(m.Msg==0x201 || m.Msg==0x202){
                    long coord=m.LParam.ToInt64();
                    int i=Layout.Hit(new Point((short)coord,(short)(coord>>16)));
                    if(m.Msg==0x201){
                        pressed=i;
                        if(i>=0){pressedHost=items[i].host;pressedThread=items[i].thread;pressedTurn=items[i].turn;}
                    }else{
                        int down=pressed;pressed=-1;
                        if(down!=i || i==-1)return;
                        if(i<0)ChangePage(i==SessionLayout.Next?1:-1);
                        else if(items[i].host==pressedHost && items[i].thread==pressedThread && items[i].turn==pressedTurn)
                            onClick(items[i]);
                    }
                    return;
                }
            }
            base.WndProc(ref m);
        }
        internal void Hide(){
            if(visible && Handle!=IntPtr.Zero)ShowWindow(Handle,0);
            visible=false;items=null;page=0;pressed=-1;
        }
        public void Dispose(){
            if(disposed)return;
            disposed=true;Hide();
            if(Handle!=IntPtr.Zero)DestroyHandle();
            if(background!=null)background.Dispose();
        }

        static GraphicsPath Shape(Rectangle r,float s,int tip,bool above){
            var path=new GraphicsPath();
            float l=r.Left,t=r.Top,b=r.Bottom,x=r.Right,d=Math.Min(r.Height-1,28*s);
            path.AddArc(l,t,d,d,180,90);
            if(tip>0 && !above)path.AddLines(new[]{new PointF(tip-8*s,t),new PointF(tip,t-8*s),new PointF(tip+8*s,t)});
            path.AddArc(x-d,t,d,d,270,90);
            path.AddArc(x-d,b-d,d,d,0,90);
            if(tip>0 && above)path.AddLines(new[]{new PointF(tip+8*s,b),new PointF(tip,b+8*s),new PointF(tip-8*s,b)});
            path.AddArc(l,b-d,d,d,90,90);
            path.CloseFigure();return path;
        }
        static void Surface(Graphics g,Rectangle r,float s,bool dark,int tip,bool above){
            var top=dark?Color.FromArgb(49,45,68):Color.White;
            var bottom=dark?Color.FromArgb(36,33,51):Color.FromArgb(245,243,255);
            using(var path=Shape(r,s,tip,above))
            using(var shadow=new SolidBrush(Color.FromArgb(dark?42:24,35,19,65)))
            using(var border=new Pen(dark?Color.FromArgb(94,87,121):Color.FromArgb(209,202,236),s))
            using(var fill=new LinearGradientBrush(RectangleF.Inflate(r,0,10*s),top,bottom,90f)){
                var save=g.Save();g.TranslateTransform(0,2*s);g.FillPath(shadow,path);g.Restore(save);
                g.FillPath(fill,path);g.DrawPath(border,path);
            }
        }
        static void Chevron(Graphics g,float x,float y,float s,Color tint){
            using(var pen=new Pen(tint,1.6f*Math.Abs(s))){
                pen.StartCap=pen.EndCap=LineCap.Round;pen.LineJoin=LineJoin.Round;
                g.DrawLines(pen,new[]{new PointF(x-s*1.7f,y-s*3.5f),new PointF(x+s*1.7f,y),new PointF(x-s*1.7f,y+s*3.5f)});
            }
        }
        static void Badge(Graphics g,float x,float y,float s,string state,bool dark){
            bool done=state=="completed",failed=state=="failed"||state=="error";
            Color color=done?Color.FromArgb(22,164,111):failed?Color.FromArgb(221,61,84):
                state=="running"?(dark?Color.FromArgb(168,151,255):Color.FromArgb(106,79,218)):Color.FromArgb(202,127,32);
            var save=g.Save();g.TranslateTransform(x,y);g.ScaleTransform(s,s);
            if(state=="running"){
                using(var track=new Pen(Color.FromArgb(60,color),2))g.DrawEllipse(track,-6.5f,-6.5f,13,13);
            }else using(var fill=new SolidBrush(color))using(var pen=new Pen(Color.White,1.8f)){
                g.FillEllipse(fill,-8,-8,16,16);
                pen.StartCap=pen.EndCap=LineCap.Round;pen.LineJoin=LineJoin.Round;
                if(done)g.DrawLines(pen,new[]{new PointF(-4,0),new PointF(-1.1f,2.9f),new PointF(4,-2.8f)});
                else if(failed){g.DrawLine(pen,0,-4,0,1);g.FillEllipse(Brushes.White,-1,2.6f,2,2);}
                else{g.DrawLine(pen,-2,-3,-2,3);g.DrawLine(pen,2,-3,2,3);}
            }
            g.Restore(save);
        }
        static Bitmap PaintBase(SessionLayout a,SessionNotice[] notices,bool dark){
            int factor=a.scale<1.5f?2:1;
            var bmp=new Bitmap(a.area.Width*factor,a.area.Height*factor,PixelFormat.Format32bppPArgb);
            float s=a.scale;
            var muted=dark?Color.FromArgb(184,175,218):Color.FromArgb(118,105,157);
            using(var g=Graphics.FromImage(bmp))
            using(var f=new Font("Microsoft YaHei UI",13*s,FontStyle.Regular,GraphicsUnit.Pixel))
            using(var ink=new SolidBrush(dark?Color.FromArgb(248,246,255):Color.FromArgb(45,38,70)))
            using(var format=new StringFormat{LineAlignment=StringAlignment.Center,Trimming=StringTrimming.EllipsisCharacter,FormatFlags=StringFormatFlags.NoWrap}){
                g.ScaleTransform(factor,factor);
                g.SmoothingMode=SmoothingMode.AntiAlias;
                g.TextRenderingHint=TextRenderingHint.AntiAliasGridFit;
                for(int i=0;i<a.rows.Length;i++){
                    var r=a.rows[i];var n=notices[a.first+i];
                    float mid=r.Top+r.Height*.5f;
                    Surface(g,r,s,dark,i==(a.above?a.rows.Length-1:0)?a.tail:0,a.above);
                    Badge(g,r.Left+19*s,mid,s,n.state,dark);
                    string title=String.IsNullOrWhiteSpace(n.title)?"Codex 会话":n.title.Trim().Replace('\n',' ').Replace('\r',' ');
                    g.DrawString(title,f,ink,new RectangleF(r.Left+34*s,r.Top,r.Width-58*s,r.Height),format);
                    Chevron(g,r.Right-15*s,mid,s,muted);
                }
                if(a.pages>1){
                    var r=a.pager;
                    Surface(g,r,s,dark,0,a.above);
                    format.Alignment=StringAlignment.Center;
                    using(var digits=new Font("Segoe UI Semibold",12*s,GraphicsUnit.Pixel))
                        g.DrawString((a.page+1)+" / "+a.pages,digits,ink,r,format);
                    Chevron(g,a.previous.Left+a.previous.Width*.5f,r.Top+r.Height*.5f,-s,muted);
                    Chevron(g,a.next.Left+a.next.Width*.5f,r.Top+r.Height*.5f,s,muted);
                }
            }
            if(factor==1)return bmp;
            var result=new Bitmap(a.area.Width,a.area.Height,PixelFormat.Format32bppPArgb);
            using(bmp)using(var g=Graphics.FromImage(result)){
                g.CompositingMode=CompositingMode.SourceCopy;
                g.PixelOffsetMode=PixelOffsetMode.HighQuality;
                g.InterpolationMode=InterpolationMode.HighQualityBilinear;
                g.DrawImage(bmp,0,0,result.Width,result.Height);
            }
            return result;
        }
        static void Progress(Bitmap image,SessionLayout a,SessionNotice[] notices,bool dark,int frame){
            float s=a.scale;
            using(var g=Graphics.FromImage(image))
            using(var pen=new Pen(dark?Color.FromArgb(181,165,255):Color.FromArgb(105,76,215),2.2f*s)){
                g.SmoothingMode=SmoothingMode.AntiAlias;
                pen.StartCap=pen.EndCap=LineCap.Round;
                for(int i=0;i<a.rows.Length;i++)if(notices[a.first+i].state=="running"){
                    var r=a.rows[i];
                    g.DrawArc(pen,r.Left+12.5f*s,r.Top+r.Height*.5f-6.5f*s,13*s,13*s,30*frame-90,228);
                }
            }
        }
        internal static Bitmap Paint(SessionLayout layout,SessionNotice[] notices,bool dark,int frame){
            var image=PaintBase(layout,notices,dark);
            Progress(image,layout,notices,dark,frame);return image;
        }
    }
}
