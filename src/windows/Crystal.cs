using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;

namespace CodexMonitor {
    enum QuotaTone {Normal,Orange,Red}

    sealed class Crystal:IDisposable {
        // Character coordinates come from the transparent artwork. The orb
        // has its own coordinates so every visual element shares one transform.
        internal const string Artwork="luna-pearl.png";
        const float ArtWidth=1024f,ArtHeight=1024f;
        const float BallX=508f,BallY=660f,BallRadius=298f,BallHeight=298f;
        internal static int WidthAt(int height){return (int)Math.Round(height*ArtWidth/ArtHeight);}
        const float Cx=0f,Cy=0f,R=208f;
        const int Segments=96;
        readonly Bitmap sprite;
        readonly DragonTail tail;
        readonly DragonLegs legs;
        readonly int size,width,factor;
        readonly GraphicsPath aperture;
        struct GlassBand {
            internal int column;
            internal double bottom,depth;
            internal double Filled(double y){return Math.Max(0,Math.Min(depth,bottom-y));}
        }
        readonly GlassBand[] visible;
        readonly double[] waves=new double[Segments+1];
        readonly double capacity;
        readonly PointF[] wave=new PointF[Segments+1];
        static readonly RectangleF Glass=new RectangleF(Cx-R,Cy-R,2*R,2*R);
        static float Sin(double x){return (float)Math.Sin(x);}
        static float Cos(double x){return (float)Math.Cos(x);}
        static float Clamp(double x){return (float)Math.Max(0,Math.Min(1,x));}
        static Color Mix(Color a,Color b,float u){
            return Color.FromArgb((int)(a.R+(b.R-a.R)*u),(int)(a.G+(b.G-a.G)*u),(int)(a.B+(b.B-a.B)*u));
        }
        internal static double? Fraction(Reading d,long now){
            if(d==null || d.state=="unknown" || !d.left.HasValue || double.IsNaN(d.left.Value)||double.IsInfinity(d.left.Value)||
                d.left.Value<0||d.left.Value>100||d.reset<=now||d.asOf>=d.reset||d.reset>253402300799999L)return null;
            return d.left.Value/100.0;
        }
        internal static QuotaTone Tone(double? fraction){
            if(!(fraction>=0 && fraction<=1))return QuotaTone.Normal;
            return fraction<.10?QuotaTone.Red:fraction<.20?QuotaTone.Orange:QuotaTone.Normal;
        }
        internal static bool Stale(Reading d,long now){
            return d!=null && (d.state=="stale" || d.asOf<=0 || d.asOf<now-1800000 || d.asOf>now+60000);
        }
        internal Crystal(int pixels,byte[] png) {
            size=pixels;width=WidthAt(pixels);factor=pixels<164?2:1;
            int edge=size*factor;
            sprite=new Bitmap(WidthAt(edge),edge,PixelFormat.Format32bppPArgb);
            using(var stream=new MemoryStream(png,false))
            using(var img=Image.FromStream(stream))
            using(var g=Graphics.FromImage(sprite))
            using(var attr=new ImageAttributes()){
                attr.SetWrapMode(WrapMode.TileFlipXY);
                // Do not let the artist's faint peripheral glow capture desktop
                // clicks. Apply the alpha cutoff only to the live Windows layer.
                var alpha=new ColorMatrix();
                alpha.Matrix33=1.08f;alpha.Matrix43=-.08f;
                attr.SetColorMatrix(alpha);
                g.InterpolationMode=InterpolationMode.HighQualityBicubic;
                g.PixelOffsetMode=PixelOffsetMode.HighQuality;
                g.DrawImage(img,new Rectangle(Point.Empty,sprite.Size),0,0,img.Width,img.Height,GraphicsUnit.Pixel,attr);
                legs=new DragonLegs(img,g,sprite.Width/ArtWidth,sprite.Height/ArtHeight);
                tail=new DragonTail(img,g,sprite.Width/ArtWidth,sprite.Height/ArtHeight);
                // The supplied PNG has translucent glass. Use its alpha to
                // measure all visible intervals, including beneath the arm,
                // between tassels and either side of the tail.
                visible=MeasureGlass((Bitmap)img);
            }
            foreach(var band in visible)capacity+=band.depth;
            if(capacity<=0)throw new InvalidDataException("Empty crystal aperture");
            aperture=new GraphicsPath();
            aperture.AddEllipse(Glass);
        }
        static GlassBand[] MeasureGlass(Bitmap image){
            var bands=new List<GlassBand>();
            for(int i=1;i<Segments;i++){
                double x=2.0*i/Segments-1;
                int px=(int)Math.Round(BallX+x*BallRadius);
                double rim=BallHeight*Math.Sqrt(1-x*x);
                int top=(int)Math.Ceiling(BallY-rim),bottom=(int)Math.Floor(BallY+rim);
                int start=top;
                for(int y=top;y<=bottom;y++){
                    if(y<bottom && image.GetPixel(px,y).A<175)continue;
                    if(y>start)bands.Add(new GlassBand{column=i,bottom=(y-BallY)/BallHeight,depth=(y-start)/BallHeight});
                    start=y+1;
                }
            }
            return bands.ToArray();
        }
        // In a circular vessel 10% of the height is not 10% of the visible
        // capacity. Solve for the actual submerged cross section with both waves.
        internal double Surface(double amount,double t) {
            amount=Math.Max(0,Math.Min(1,amount));
            double amplitude=.037*Math.Min(1,Math.Min(amount,1-amount)*12);
            for(int i=0;i<=Segments;i++){
                double x=2.0*i/Segments-1;
                waves[i]=amplitude*(Math.Sin(5.3*x+2.26*t)+.36*Math.Sin(9*x-1.76*t));
            }
            double lo=-1.1,hi=1.1;
            for(int step=0;step<20;step++){
                double y=(lo+hi)*.5,filled=0;
                foreach(var band in visible)filled+=band.Filled(y+waves[band.column]);
                if(filled>amount*capacity)lo=y;else hi=y;
            }
            double baseY=amount<=0?1.02:amount>=1?-1.02:(lo+hi)*.5;
            for(int i=0;i<=Segments;i++)
                wave[i]=new PointF(Cx-R+2*R*i/Segments,Cy+R*(float)(baseY+waves[i]));
            return baseY;
        }
        internal double VisibleFraction(){
            double sum=0;
            foreach(var band in visible)sum+=band.Filled((wave[band.column].Y-Cy)/R);
            return sum/capacity;
        }
        static void Glow(Graphics g,PointF center,float rx,float ry,Color tint){
            using(var path=new GraphicsPath()){
                path.AddEllipse(center.X-rx,center.Y-ry,rx*2,ry*2);
                using(var b=new PathGradientBrush(path)){
                    b.CenterColor=tint;b.SurroundColors=new[]{Color.FromArgb(0,tint)};
                    g.FillPath(b,path);
                }
            }
        }
        static void Spark(Graphics g,float x,float y,float r,Color c){
            if(r<.8f)return;
            using(var p=new GraphicsPath())using(var b=new SolidBrush(c)){
                p.AddBezier(x,y-1.24f*r,x+.16f*r,y-.22f*r,x+.19f*r,y-.17f*r,x+r,y);
                p.AddBezier(x+r,y,x+.19f*r,y+.14f*r,x+.16f*r,y+.17f*r,x,y+r*1.24f);
                p.AddBezier(x,y+r*1.24f,x-.16f*r,y+.17f*r,x-.19f*r,y+.14f*r,x-r,y);
                p.AddBezier(x-r,y,x-.19f*r,y-.17f*r,x-.16f*r,y-.22f*r,x,y-r*1.24f);
                p.CloseFigure();g.FillPath(b,p);
            }
        }
        static void Highlight(Graphics g,float x,float y,float width,float height,float degrees,int alpha) {
            var state=g.Save();g.TranslateTransform(x,y);g.RotateTransform(degrees);
            using(var brush=new SolidBrush(Color.FromArgb(alpha,255,255,255)))
                g.FillEllipse(brush,-width/2,-height/2,width,height);
            g.Restore(state);
        }
        void Liquid(Graphics g,double? value,double t,bool muted,float hover,QuotaTone tone){
            double amount=value??0;
            double height=Surface(amount,t);
            Color top,middle,foot,reflection;
            switch(tone){
                case QuotaTone.Red:
                    top=Color.FromArgb(255,120,128);middle=Color.FromArgb(255,52,71);
                    foot=Color.FromArgb(192,15,52);reflection=Color.FromArgb(255,76,82);break;
                case QuotaTone.Orange:
                    top=Color.FromArgb(255,207,104);middle=Color.FromArgb(255,146,34);
                    foot=Color.FromArgb(222,89,12);reflection=Color.FromArgb(255,173,62);break;
                default:
                    top=Color.FromArgb(100,249,246);middle=Color.FromArgb(42,158,248);
                    foot=Color.FromArgb(93,61,202);reflection=Color.FromArgb(153,221,255);break;
            }
            if(muted){
                top=Mix(top,Color.FromArgb(205,213,228),.72f);
                middle=Mix(middle,Color.FromArgb(151,155,190),.72f);
                foot=Mix(foot,Color.FromArgb(106,103,153),.72f);
            }
            var before=g.Save();
            g.SetClip(aperture,CombineMode.Intersect);
            using(var glass=new LinearGradientBrush(Glass,Color.FromArgb(238,236,255),Color.FromArgb(192,186,244),72f))
                g.FillEllipse(glass,Glass);
            float y=Cy+R*(float)height;
            if(amount>0){
                var fill=g.Save();
                using(var water=new GraphicsPath()){
                    water.AddLines(wave);
                    water.AddLine(Cx+R,Cy+R+3,Cx-R,Cy+R+3);
                    water.CloseFigure();
                    g.SetClip(water,CombineMode.Intersect);
                }
                using(var paint=new LinearGradientBrush(new RectangleF(Cx-R,y-3,2*R,Cy+R-y+9),top,foot,90f)){
                    paint.InterpolationColors=new ColorBlend{Colors=new[]{top,middle,foot,Mix(middle,Color.White,.55f)},Positions=new[]{0f,.42f,.91f,1f}};
                    g.FillRectangle(paint,Glass);
                }
                Glow(g,new PointF(Cx+56*Sin(t*.91),y+(Cy+R-y)*.26f),204,167,Color.FromArgb(115,top));
                Glow(g,new PointF(Cx-74,Cy+137),126,72,Color.FromArgb(146,reflection));
                using(var band=new Pen(Color.FromArgb(42,255,255,255),13))
                using(var fine=new Pen(Color.FromArgb(101,255,255,255),3)){
                    float drift=16*Sin(t*1.7);
                    g.DrawBezier(band,Cx-203,Cy-23+drift,Cx-123,Cy+89,Cx+112,Cy-34,Cx+222,Cy+41-drift);
                    g.DrawBezier(fine,Cx-222,Cy-18+drift,Cx-87,Cy+104,Cx+81,Cy-21,Cx+222,Cy+48-drift);
                }
                for(int i=0;i<19;i++){
                    double u=(t*(.095+.015*(i%5))+i*.61803399)%1;
                    float radius=(3.8f+2.1f*(i%4))*(.55f+.45f*Sin(Math.PI*u));
                    float x=Cx+R*(.79f*Sin(i*22.81)+.062f*Sin(2*t+i));
                    float bottom=Cy+(float)Math.Sqrt(R*R-(x-Cx)*(x-Cx));
                    float yy=bottom-(bottom-y+5)*(float)u;
                    int a=(int)(198*Sin(Math.PI*u));
                    if(i%4==0)Spark(g,x,yy,radius*2.2f,Color.FromArgb(a,255,255,255));
                    else if(i%3==0){
                        using(var pen=new Pen(Color.FromArgb(a,238,251,255),2.2f))g.DrawEllipse(pen,x-radius,yy-radius,2*radius,2*radius);
                    }else using(var ink=new SolidBrush(Color.FromArgb(a,243,254,255)))g.FillEllipse(ink,x-radius,yy-radius,2*radius,2*radius);
                }
                g.Restore(fill);
                if(amount<1){
                    using(var glow=new Pen(Color.FromArgb(80,top),16))
                    using(var crest=new Pen(Color.FromArgb(215,247,255,255),4.8f)){
                        g.DrawLines(glow,wave);g.DrawLines(crest,wave);
                    }
                    float gleamX=Cx+R*.48f*Sin(t*1.33);
                    Glow(g,new PointF(gleamX,y),72,19,Color.FromArgb(130,255,255,255));
                }
            }
            // An empty, measured quota gets a warm rim. Missing readings leave
            // clear glass. Neither case invents a water level.
            if(value.HasValue && amount==0 && lastReading==0 && !muted){
                using(var halo=new Pen(Color.FromArgb(98,top),22))
                using(var edgeLine=new Pen(Color.FromArgb(225,middle),7)){
                    g.DrawArc(halo,Glass,35,110);
                    g.DrawArc(edgeLine,Cx-R+6,Cy-R+6,2*R-12,2*R-12,43,94);
                }
            }
            using(var edge=new PathGradientBrush(aperture)){
                edge.CenterColor=Color.Transparent;
                edge.SurroundColors=new[]{Color.FromArgb(tone==QuotaTone.Normal?84:39,245,243,255)};
                edge.FocusScales=new PointF(.78f,.78f);
                g.FillEllipse(edge,Glass);
            }
            // The highlight at upper left is part of the supplied artwork.
            using(var pen=new Pen(Color.FromArgb(147,255,255,255),10)){
                pen.StartCap=pen.EndCap=LineCap.Round;
                g.DrawBezier(pen,176,49,160,108,119,150,69,163);
            }
            float light=.5f+.5f*Sin(2.72*t);
            Glow(g,new PointF(137,-72),56,60,Color.FromArgb((int)(60+80*light),255,255,255));
            Spark(g,137,-72,9+10*light+8*hover,Color.White);
            Spark(g,-121,105,10+7*Sin(2*t+3),Color.White);
            Spark(g,73,-98,5+3*Cos(t*2),Color.FromArgb(211,255,255,255));
            g.Restore(before);
        }
        static void Eyes(Graphics g,double t,float hover){
            double d=Math.Abs(t%5.8-4.72);
            if(d<.145){
                float close=Clamp((.145-d)/.075);
                var state=g.Save();
                using(var lids=new GraphicsPath()){
                    lids.AddBezier(246,346,267,352,267,324,297,338);
                    lids.AddBezier(297,338,319,353,306,374,289,376);
                    lids.AddBezier(289,376,267,379,264,364,245,363);
                    lids.AddBezier(245,363,263,362,249,357,246,346);
                    lids.CloseFigure();
                    lids.AddBezier(339,317,341,296,368,282,404,289);
                    lids.AddBezier(404,289,394,303,405,327,380,334);
                    lids.AddBezier(380,334,361,341,345,328,339,317);
                    lids.CloseFigure();
                    g.SetClip(lids,CombineMode.Intersect);
                    using(var skin=new SolidBrush(Color.FromArgb(255,239,232))){
                        g.FillRectangle(skin,242,330,76,49*close);
                        g.FillRectangle(skin,335,284,75,55*close);
                    }
                    Glow(g,new PointF(293,376),38,15,Color.FromArgb(112,255,173,181));
                    Glow(g,new PointF(386,332),38,15,Color.FromArgb(106,255,173,181));
                }
                g.Restore(state);
                using(var lashes=new Pen(Color.FromArgb(75,46,66),5.1f)){
                    lashes.StartCap=lashes.EndCap=LineCap.Round;
                    float a=346+18*close,b=303+22*close;
                    g.DrawBezier(lashes,258,a,274,a+13*close,292,a+5*close,302,a-9);
                    g.DrawBezier(lashes,352,b,365,b+6*close,387,b-2*close,395,b-16);
                }
            }else{
                float pulse=Clamp(.4f+.56*Sin(t*2.25)+.3*hover);
                Spark(g,278,351,3.4f+3*pulse,Color.White);
                Spark(g,360,312,3.4f+3*pulse,Color.White);
            }
        }
        // A tiny, wordless response to the pointer. All text except the readout
        // stays on the separate, mouse-transparent speech layer.
        static void Charm(Graphics g,double t,float hover){
            float pulse=Clamp(.52+.48*Sin(t*1.65));
            Spark(g,111,308,9+11*pulse,Color.FromArgb(226,180,151,255));
            Spark(g,133,271,9-4*pulse,Color.FromArgb(224,138,203,254));
            Spark(g,903,240,8+10*(1-pulse),Color.FromArgb(219,185,163,244));
            if(hover<.02f)return;
            var save=g.Save();
            g.TranslateTransform(247+6*Sin(t*2.2),111-28*hover+4*Cos(t*2.2));
            g.RotateTransform(13);
            float k=hover*(1+.06f*Sin(t*4));
            g.ScaleTransform(k,k);
            using(var heart=new GraphicsPath()){
                heart.AddBezier(0,-17,-39,-64,-79,-3,0,39);
                heart.AddBezier(0,39,79,-3,39,-64,0,-17);
                heart.CloseFigure();
                using(var fill=new LinearGradientBrush(new RectangleF(-45,-34,90,76),Color.FromArgb(255,206,229),Color.FromArgb(252,126,169),90f))
                using(var border=new Pen(Color.FromArgb(252,244,254),7)){
                    border.LineJoin=LineJoin.Round;
                    g.DrawPath(border,heart);g.FillPath(fill,heart);
                }
                g.FillEllipse(Brushes.White,-26,-19,12,10);
            }
            g.Restore(save);
        }
        // The numeric readout always follows telemetry, even while the liquid is
        // easing. Keep the same glyph paths until the reported percentage changes.
        readonly GraphicsPath number=new GraphicsPath();
        double? lastReading;
        internal static string Percent(double? value){
            if(!value.HasValue||!(value>=0&&value<=1))return null;
            // Keep rounding from crossing a warning threshold or implying a
            // fully spent / entirely unused quota. The liquid uses raw values.
            double pct=value.Value*100,rounded=Math.Floor(pct*10+.5+1e-10)/10;
            if(rounded==0 && pct>0)return "<0.1%";
            string prefix=(rounded==10 || rounded==20 || rounded==100) && pct<rounded?"<":"";
            return prefix+rounded.ToString("0.#",System.Globalization.CultureInfo.InvariantCulture)+"%";
        }
        void SetNumber(double? reading){
            if(lastReading==reading)return;
            lastReading=reading;
            number.Reset();
            string text=Percent(reading);
            if(text==null)return;
            using(var family=new FontFamily("Segoe UI"))
            using(var format=new StringFormat(StringFormat.GenericTypographic))
            using(var sign=new GraphicsPath()){
                number.AddString(text.Substring(0,text.Length-1),family,(int)FontStyle.Bold,100,PointF.Empty,format);
                sign.AddString("%",family,(int)FontStyle.Bold,70,PointF.Empty,format);
                var d=number.GetBounds();var p=sign.GetBounds();
                using(var align=new Matrix()){
                    align.Translate(d.Right-p.Left+5,d.Bottom-p.Bottom-2);
                    sign.Transform(align);
                }
                number.AddPath(sign,false);
                var bounds=number.GetBounds();
                float k=Math.Min(1.09f*R/bounds.Width,.41f*R/bounds.Height);
                using(var fit=new Matrix(k,0,0,k,Cx-.085f*R-(bounds.Left+bounds.Width/2)*k,Cy+.028f*R-(bounds.Top+bounds.Height/2)*k))
                    number.Transform(fit);
            }
        }
        void DrawNumber(Graphics g,QuotaTone tone,bool muted){
            if(number.PointCount==0)return;
            var ink=tone==QuotaTone.Red?Color.FromArgb(179,23,53):
                tone==QuotaTone.Orange?Color.FromArgb(182,76,0):Color.FromArgb(63,52,136);
            if(muted)ink=Mix(ink,Color.FromArgb(106,107,143),.65f);
            using(var shadow=new Pen(Color.FromArgb(48,ink),R*.093f))
            using(var stroke=new Pen(Color.FromArgb(238,ink),R*.06f)){
                stroke.LineJoin=LineJoin.Round;shadow.LineJoin=LineJoin.Round;
                var st=g.Save();g.TranslateTransform(0,R*.026f);
                g.DrawPath(shadow,number);g.Restore(st);
                g.DrawPath(stroke,number);
                g.FillPath(Brushes.White,number);
            }
        }
        internal Bitmap Frame(double? fraction,double t,float hover,bool muted){
            return Frame(fraction,t,hover,muted,fraction);
        }
        internal Bitmap Frame(double? fraction,double t,float hover,bool muted,double? reading){
            int fw=width*factor,fh=size*factor;
            int x=(fw-sprite.Width)/2,y=(fh-sprite.Height)/2;
            float sx=sprite.Width/ArtWidth,sy=sprite.Height/ArtHeight;
            var work=new Bitmap(fw,fh,PixelFormat.Format32bppPArgb);
            using(var g=Graphics.FromImage(work)){
                g.Clear(Color.Transparent);
                g.SmoothingMode=SmoothingMode.AntiAlias;
                g.PixelOffsetMode=PixelOffsetMode.HighQuality;
                var baseLayer=g.Save();
                g.TranslateTransform(x,y);g.ScaleTransform(sx,sy);
                Glow(g,new PointF(BallX,975),247,18,Color.FromArgb(54,48,31,87));
                g.Restore(baseLayer);
                y+=(int)Math.Round((6*Sin(t*Math.PI/2)-4*hover)*sy);
                var body=g.Save();
                g.TranslateTransform(x,y);g.ScaleTransform(sx,sy);
                // The glass and the hand-drawn tail cross in the original.
                // Paint the water behind the PNG and the readout in front.
                using(var rim=new SolidBrush(Color.FromArgb(202,196,233)))
                    g.FillEllipse(rim,BallX-309,BallY-309,618,618);
                g.TranslateTransform(BallX,BallY);g.ScaleTransform(BallRadius/R,BallHeight/R);
                SetNumber(reading);
                var tone=Tone(reading);
                Liquid(g,fraction,t,muted,hover,tone);
                g.Restore(body);
                g.DrawImageUnscaled(sprite,x,y);
                g.TranslateTransform(x,y);g.ScaleTransform(sx,sy);
                legs.Draw(g,t);
                tail.Draw(g,t);
                var glass=g.Save();
                g.TranslateTransform(BallX,BallY);g.ScaleTransform(BallRadius/R,BallHeight/R);
                DrawNumber(g,tone,muted);
                g.Restore(glass);
                Eyes(g,t,hover);
                Charm(g,t,hover);
            }
            if(factor==1)return work;
            var final=new Bitmap(width,size,PixelFormat.Format32bppPArgb);
            using(work)using(var g=Graphics.FromImage(final)){
                g.PixelOffsetMode=PixelOffsetMode.HighQuality;
                g.CompositingMode=CompositingMode.SourceCopy;
                g.InterpolationMode=InterpolationMode.HighQualityBilinear;
                g.DrawImage(work,0,0,width,size);
            }
            return final;
        }
        public void Dispose(){legs.Dispose();tail.Dispose();sprite.Dispose();aperture.Dispose();number.Dispose();}
    }
}
