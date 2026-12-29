using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;

namespace CodexMonitor {
    // Two overlapping joints follow the supplied artwork. The supporting part
    // stays against the glass, while the free tip follows the lower bend.
    sealed class DragonTail:IDisposable {
        readonly Bitmap bend,tip;
        readonly Rectangle lower=new Rectangle(551,842,134,124);
        readonly Rectangle end=new Rectangle(666,852,113,112);
        static GraphicsPath Outline(){
            var p=new GraphicsPath();
            p.AddLines(new[]{new PointF(567,844),new PointF(620,844),new PointF(615,866),
                new PointF(620,891),new PointF(632,909),new PointF(650,922),new PointF(664,929),
                new PointF(681,931),new PointF(710,930),new PointF(733,919),new PointF(747,907),
                new PointF(753,891),new PointF(748,873),new PointF(736,870),new PointF(718,884),
                new PointF(717,872),new PointF(732,859),new PointF(750,858),new PointF(775,868),
                new PointF(775,961),new PointF(654,961),new PointF(631,953),new PointF(608,945),
                new PointF(586,931),new PointF(570,895),new PointF(561,889),new PointF(561,856)});
            p.CloseFigure();return p;
        }
        static Bitmap Part(Image art,Rectangle box,float sx,float sy,GraphicsPath path){
            var image=new Bitmap((int)Math.Ceiling(box.Width*sx*1.6),(int)Math.Ceiling(box.Height*sy*1.6),PixelFormat.Format32bppPArgb);
            using(var g=Graphics.FromImage(image)){
                g.ScaleTransform((float)image.Width/box.Width,(float)image.Height/box.Height);
                g.TranslateTransform(-box.X,-box.Y);
                g.SetClip(path);
                g.InterpolationMode=InterpolationMode.HighQualityBicubic;
                g.PixelOffsetMode=PixelOffsetMode.HighQuality;
                g.DrawImage(art,0,0,1024,1024);
            }
            return image;
        }
        internal DragonTail(Image art,Graphics g,float sx,float sy){
            using(var p=Outline()){
                bend=Part(art,lower,sx,sy,p);
                tip=Part(art,end,sx,sy,p);
                var saved=g.Save();g.ScaleTransform(sx,sy);
                g.CompositingMode=CompositingMode.SourceCopy;
                using(var cut=new Region(p)){
                    cut.Intersect(new Rectangle(540,854,250,125));
                    g.FillRegion(Brushes.Transparent,cut);
                }
                g.Restore(saved);
            }
        }
        internal void Draw(Graphics g,double t){
            double phase=t*Math.PI/2;
            float sweep=(float)(7.8*Math.Sin(phase)+1.4*Math.Sin(2*phase));
            float follow=(float)(9*(Math.Sin(phase-.72)+Math.Sin(.72))+3*(Math.Sin(2*phase+.4)-Math.Sin(.4)));
            var state=g.Save();
            g.InterpolationMode=InterpolationMode.HighQualityBilinear;
            g.TranslateTransform(591,851);g.RotateTransform(sweep);g.TranslateTransform(-591,-851);
            g.DrawImage(bend,lower);
            g.TranslateTransform(675,944);g.RotateTransform(follow);g.TranslateTransform(-675,-944);
            g.DrawImage(tip,end);
            g.Restore(state);
        }
        public void Dispose(){bend.Dispose();tip.Dispose();}
    }
}
