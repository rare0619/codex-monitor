using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Globalization;
using System.Runtime.InteropServices;

namespace CodexMonitor {
    // Keep one quiet baseline. Values are rendered as antialiased, premultiplied pixels.
    static class InlineMeter {
        internal const int Normal=350, Slim=280, RateOnly=100, Mini=64, Height=24, DetailsWidth=286, DetailsHeight=71;
        internal static int Fit(int gap){
            return gap>=Normal?Normal:gap>=Slim?Slim:gap>=RateOnly?RateOnly:Mini;
        }
        static int GaugeX(int width) {return width>=Normal?85:width>=Slim?77:12;}
        static int InputX(int width) {return width>=Normal?183:171;}
        // The alpha gaps between glyphs are clickable too. Never include adjacent metrics.
        internal static Rectangle RateBounds(int width,float dpi) {
            int left=width>=Slim?GaugeX(width)-10:0;
            int right=width>=Slim?InputX(width)-8:width;
            return Rectangle.FromLTRB((int)Math.Round(left*dpi),(int)Math.Round(dpi),
                (int)Math.Round(right*dpi),(int)Math.Round((Height-1)*dpi));
        }
        internal static string Count(long? n) {
            if(!n.HasValue || n<0)return "—";
            double value=n.Value;
            int level=0;
            while(value>=999.5 && level<6){level++;value/=1000d;}
            return value.ToString(level==0||value>=99.95?"0":"0.#",CultureInfo.InvariantCulture)+
                (level==0?"":" KMBTPE"[level].ToString());
        }
        internal static string Percent(double? p) {
            return p.HasValue && p>=0 && p<=100?p.Value.ToString("0.0",CultureInfo.InvariantCulture)+"%":"—";
        }
        internal static string Rate(double? r) {
            if(!r.HasValue||r<0||Double.IsInfinity(r.Value)||Double.IsNaN(r.Value))return "—";
            return r<1000?r.Value.ToString("0.0",CultureInfo.InvariantCulture):
                (r.Value/1000).ToString("0.0",CultureInfo.InvariantCulture)+"k";
        }
        static void Text(Graphics g,FontFamily family,string word,float x,float mid,float size,Color c) {
            using(var outline=new GraphicsPath())
            using(var brush=new SolidBrush(c))
            using(var fmt=StringFormat.GenericTypographic) {
                // Align the digit cap height across fonts instead of centering descenders.
                outline.AddString("8",family,0,size,PointF.Empty,fmt);
                var bounds=outline.GetBounds();
                float y=mid-bounds.Top-bounds.Height*.5f;
                outline.Reset();
                outline.AddString(word,family,0,size,new PointF(x,y),fmt);
                g.FillPath(brush,outline);
            }
        }
        static void CacheRing(Graphics g,float x,float y,double? value,Color fg) {
            using(var track=new Pen(Color.FromArgb(68,fg),1.9f))
            using(var arc=new Pen(fg,1.9f)){
                g.DrawEllipse(track,x-5.65f,y-5.65f,11.3f,11.3f);
                if(!value.HasValue||value<=0||value>100)return;
                if(value>=99.8)g.DrawEllipse(arc,x-5.65f,y-5.65f,11.3f,11.3f);
                else {
                    arc.StartCap=LineCap.Round;arc.EndCap=LineCap.Round;
                    g.DrawArc(arc,x-5.65f,y-5.65f,11.3f,11.3f,-90,(float)(3.6*value));
                }
            }
        }
        static void Gauge(Graphics g,float x,float y,Color c) {
            using(var pen=new Pen(c,1.35f))
            using(var fill=new SolidBrush(c)){
                pen.StartCap=pen.EndCap=LineCap.Round;
                g.DrawEllipse(pen,x-6,y-6,12,12);
                g.DrawLine(pen,x-3.2f,y+.5f,x-3.2f,y+.1f);
                g.DrawLine(pen,x-2.4f,y-2.3f,x-2.1f,y-2);
                g.DrawLine(pen,x,y-3.35f,x,y-3.05f);
                g.FillEllipse(fill,x-1.25f,y-.65f,2.5f,2.5f);
                g.DrawLine(pen,x,y+.6f,x+3.35f,y-1.45f);
            }
        }
        static void Direction(Graphics g,float x,float mid,bool input,Color tint,float size){
            var state=g.Save();
            g.TranslateTransform(x,mid);
            g.ScaleTransform(size,size);
            using(var pen=new Pen(tint,1.45f)){
                pen.StartCap=pen.EndCap=LineCap.Round;pen.LineJoin=LineJoin.Round;
                g.DrawLine(pen,0,-5,0,2);
                float y=input?2:-5, step=input?-2.8f:2.8f;
                g.DrawLines(pen,new[]{new PointF(-3,y+step),new PointF(0,y),new PointF(3,y+step)});
                g.DrawLines(pen,new[]{new PointF(-5,3),new PointF(-5,5),new PointF(5,5),new PointF(5,3)});
            }
            g.Restore(state);
        }
        // Render the popup and the rate as a single disabled, transparent
        // surface. Only the original rate rectangle participates in hover.
        internal static Point DetailOrigin(Point rate,Rectangle client,int width,float dpi){
            int w=(int)Math.Ceiling(DetailsWidth*dpi),h=(int)Math.Ceiling(DetailsHeight*dpi);
            int left=rate.X-(int)Math.Round((DetailsWidth-width)*dpi/2);
            return new Point(Math.Max(client.Left+3,Math.Min(left,client.Right-w-3)),rate.Y-h);
        }
        static string DetailNumber(long? n){
            if(!n.HasValue || n<0)return "—";
            return n>=100000000?Count(n):n.Value.ToString("N0",CultureInfo.InvariantCulture);
        }
        static void Details(Graphics g,Reading v,bool dark,float arrow,FontFamily digits){
            Color surface=dark?Color.FromArgb(37,38,42):Color.White;
            Color edge=dark?Color.FromArgb(69,71,77):Color.FromArgb(214,219,225);
            Color fg=dark?Color.FromArgb(241,243,246):Color.FromArgb(35,41,50);
            Color faint=dark?Color.FromArgb(178,183,195):Color.FromArgb(100,108,123);
            Color good=dark?Color.FromArgb(148,214,113):Color.FromArgb(37,121,60);
            using(var path=new GraphicsPath())
            using(var fill=new SolidBrush(surface))
            using(var stroke=new Pen(edge,1))
            using(var shadow=new SolidBrush(Color.FromArgb(dark?42:13,0,0,0)))
            using(var font=new Font("Microsoft YaHei UI",11,FontStyle.Regular,GraphicsUnit.Pixel)){
                path.AddArc(3,2,22,22,180,90);path.AddArc(261,2,22,22,270,90);
                path.AddArc(261,38,22,22,0,90);
                arrow=Math.Max(23,Math.Min(263,arrow));
                path.AddLines(new[]{new PointF(arrow+6,60),new PointF(arrow,66),new PointF(arrow-6,60)});
                path.AddArc(3,38,22,22,90,90);path.CloseFigure();
                var s=g.Save();g.TranslateTransform(0,2);g.FillPath(shadow,path);g.Restore(s);
                g.FillPath(fill,path);g.DrawPath(stroke,path);
                g.DrawLine(stroke,88,15,88,47);g.DrawLine(stroke,185,15,185,47);
                Text(g,font.FontFamily,"缓存命中率",16,19,10.8f,faint);
                Text(g,font.FontFamily,"输入",117,19,10.8f,faint);
                Text(g,font.FontFamily,"输出",214,19,10.8f,faint);
                Direction(g,105,19,true,faint,.85f);Direction(g,202,19,false,faint,.85f);
                Text(g,digits,Percent(v==null?null:v.turnCacheHitPercent),16,41,14.2f,good);
                Text(g,digits,DetailNumber(v==null?null:v.turnInput),100,41,13.4f,fg);
                Text(g,digits,DetailNumber(v==null?null:v.turnOutput),197,41,13.4f,fg);
            }
        }
        internal static Bitmap Paint(Reading v,float dpi,int width,int palette,bool moving,bool previous=false,bool hover=false,int offset=-1,bool combined=false) {
            int w=(int)Math.Ceiling(width*dpi),h=(int)Math.Ceiling(Height*dpi);
            bool expanded=width<Slim && hover && !moving && !combined && offset>=0;
            int shift=expanded?(int)Math.Ceiling(DetailsHeight*dpi):0;
            var bmp=new Bitmap(expanded?(int)Math.Ceiling(DetailsWidth*dpi):w,h+shift,PixelFormat.Format32bppPArgb);
            using(var g=Graphics.FromImage(bmp))
            using(var family=new Font("Segoe UI Semibold",12,FontStyle.Regular,GraphicsUnit.Pixel)){
                g.Clear(Color.Transparent);
                g.ScaleTransform(dpi,dpi);
                g.SmoothingMode=SmoothingMode.AntiAlias;
                g.PixelOffsetMode=PixelOffsetMode.HighQuality;
                g.CompositingQuality=CompositingQuality.HighQuality;
                bool normal=width>=Normal, full=width>=Slim, icons=width>=RateOnly;
                if(expanded){
                    Details(g,v,palette==1,(offset+w*.5f)/dpi,family.FontFamily);
                    g.ResetTransform();g.TranslateTransform(offset,shift);g.ScaleTransform(dpi,dpi);
                }
                Color muted=palette==1?Color.FromArgb(162,166,176):palette==2?Color.FromArgb(101,109,121):Color.FromArgb(134,141,151);
                Color green=palette==1?Color.FromArgb(131,197,85):palette==2?Color.FromArgb(36,126,62):Color.FromArgb(95,166,61);
                if(hover && !moving){
                    var box=RateBounds(width,1);
                    using(var brush=new SolidBrush(Color.FromArgb(27,green)))
                    using(var path=new GraphicsPath()){
                        path.AddArc(box.X,box.Y,10,10,180,90);path.AddArc(box.Right-10,box.Y,10,10,270,90);
                        path.AddArc(box.Right-10,box.Bottom-10,10,10,0,90);path.AddArc(box.X,box.Bottom-10,10,10,90,90);
                        path.CloseFigure();g.FillPath(brush,path);
                    }
                }
                if(moving){
                    using(var body=new SolidBrush(Color.FromArgb(238,34,38,43)))
                    using(var frame=new Pen(Color.FromArgb(160,135,203,97),1))
                    using(var path=new GraphicsPath()){
                        path.AddArc(1,1,12,12,180,90);path.AddArc(width-13,1,12,12,270,90);
                        path.AddArc(width-13,11,12,12,0,90);path.AddArc(1,11,12,12,90,90);path.CloseFigure();
                        g.FillPath(body,path);g.DrawPath(frame,path);
                    }
                    green=Color.FromArgb(131,197,85);muted=Color.FromArgb(177,183,193);
                }
                double? hit=v==null?null:v.turnCacheHitPercent, rate=v==null?null:v.turnRate;
                float mid=11.75f;
                float size=normal?12.6f:icons?12.15f:11.2f;
                if(full){
                    CacheRing(g,10,mid,hit,muted);
                    Text(g,family.FontFamily,Percent(hit),23,mid,size,muted);
                }
                float gauge=GaugeX(width);
                if(previous || combined){
                    using(var tag=new Font("Microsoft YaHei UI",10,FontStyle.Regular,GraphicsUnit.Pixel)){
                        Text(g,tag.FontFamily,previous?"上次":"合计",icons?gauge-10:22,icons?mid:5,icons?9.5f:8.5f,muted);
                    }
                } else if(icons)Gauge(g,gauge,mid,rate.HasValue?green:muted);
                bool split=(previous||combined)&&!icons;
                Text(g,family.FontFamily,Rate(rate)+(icons?" tok/s":" t/s"),icons?gauge+13:5,
                    split?16.5f:mid,split?10:size,rate.HasValue?green:muted);
                if(!full)return bmp;
                float inputX=InputX(width);
                float outputX=normal?269:228;
                Color quantity=moving||palette==1?Color.FromArgb(191,195,205):palette==2?Color.FromArgb(70,78,93):Color.FromArgb(133,140,153);
                Direction(g,inputX,mid,true,muted,1f);
                Direction(g,outputX,mid,false,muted,1f);
                if(normal){
                    using(var cjk=new Font("Microsoft YaHei UI",12,FontStyle.Regular,GraphicsUnit.Pixel)){
                        Text(g,cjk.FontFamily,"输入",inputX+11,mid,11.75f,muted);
                        Text(g,cjk.FontFamily,"输出",outputX+11,mid,11.75f,muted);
                    }
                }
                float pad=normal?39:11;
                Text(g,family.FontFamily,Count(v==null?null:v.turnInput),inputX+pad,mid,size,quantity);
                Text(g,family.FontFamily,Count(v==null?null:v.turnOutput),outputX+pad,mid,size,quantity);
            }
            return bmp;
        }

        [StructLayout(LayoutKind.Sequential, Pack=1)]
        struct Blend {internal byte mode,flags,alpha,format;}
        [DllImport("user32.dll",SetLastError=true)]
        static extern bool UpdateLayeredWindow(IntPtr hwnd,IntPtr target,ref Point pos,ref Size size,
            IntPtr source,ref Point zero,int key,ref Blend blend,int flags);
        [DllImport("gdi32.dll")]static extern IntPtr CreateCompatibleDC(IntPtr h);
        [DllImport("gdi32.dll")]static extern IntPtr SelectObject(IntPtr dc,IntPtr item);
        [DllImport("gdi32.dll")]static extern bool DeleteObject(IntPtr item);
        [DllImport("gdi32.dll")]static extern bool DeleteDC(IntPtr dc);
        internal static bool Present(IntPtr hwnd,Bitmap bmp,Point pos){
            var dc=CreateCompatibleDC(IntPtr.Zero);
            if(dc==IntPtr.Zero)return false;
            IntPtr image=IntPtr.Zero,old=IntPtr.Zero;
            try{
                image=bmp.GetHbitmap(Color.FromArgb(0));
                old=SelectObject(dc,image);
                var blend=new Blend{alpha=255,format=1};
                var size=bmp.Size;
                var zero=Point.Empty;
                return UpdateLayeredWindow(hwnd,IntPtr.Zero,ref pos,ref size,dc,ref zero,0,ref blend,2);
            }finally{
                if(old!=IntPtr.Zero)SelectObject(dc,old);
                if(image!=IntPtr.Zero)DeleteObject(image);
                DeleteDC(dc);
            }
        }
    }
}
