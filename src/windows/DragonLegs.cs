using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;

namespace CodexMonitor {
    // The far shin passes behind the dorsal fins. The near shin passes over
    // the scales. Keep both shoes and all the lace in the original artwork.
    sealed class DragonLegs : IDisposable {
        static readonly Rectangle Patch = Rectangle.FromLTRB(700,200,960,520);
        static readonly Rectangle Rear = Rectangle.FromLTRB(723,226,826,390);
        static readonly Rectangle Front = Rectangle.FromLTRB(732,289,943,496);
        readonly Bitmap originalPatch, body, rear, front;
        readonly RectangleF cut;

        static Bitmap Crop(Image art, Rectangle area) {
            var result = new Bitmap(area.Width,area.Height,PixelFormat.Format32bppPArgb);
            using (var g = Graphics.FromImage(result))
                g.DrawImageUnscaled(art,-area.X,-area.Y);
            return result;
        }

        internal DragonLegs(Image original, Graphics spriteGraphics, float sx, float sy) {
            // Align the cut with actual sprite pixels. The patch has a margin
            // around the cut so bicubic sampling never sees a transparent seam.
            var pixels = Rectangle.FromLTRB((int)(720*sx),(int)(216*sy),
                (int)Math.Ceiling(942*sx),(int)Math.Ceiling(498*sy));
            cut = new RectangleF(pixels.X/sx,pixels.Y/sy,pixels.Width/sx,pixels.Height/sy);
            originalPatch = Crop(original,Patch);
            body = Crop(original,Patch);
            rear = Crop(original,Rear);
            front = Crop(original,Front);
            PrepareRear();
            PrepareFront();
            PrepareBody();
            var state = spriteGraphics.Save();
            spriteGraphics.CompositingMode = CompositingMode.SourceCopy;
            spriteGraphics.SmoothingMode = SmoothingMode.None;
            spriteGraphics.FillRectangle(Brushes.Transparent,pixels);
            spriteGraphics.Restore(state);
        }

        void PrepareRear() {
            using (var g = Graphics.FromImage(rear))
            using (var sock = new LinearGradientBrush(new Point(738,330),new Point(772,336),
                Color.FromArgb(255,249,246), Color.FromArgb(220,206,227)))
            using (var line = new Pen(Color.FromArgb(73,46,73),2)) {
                g.TranslateTransform(-Rear.X,-Rear.Y);
                g.CompositingMode = CompositingMode.SourceCopy;
                g.FillRectangle(Brushes.Transparent,723,334,104,60);
                g.CompositingMode=CompositingMode.SourceOver;
                g.SmoothingMode = SmoothingMode.AntiAlias;
                // Extend just the hidden part of the stocking under the fin.
                g.FillPolygon(sock,new Point[]{new Point(742,332),new Point(771,332),
                    new Point(769,382),new Point(731,382)});
                g.DrawLine(line,742,333,731,382);
                g.DrawLine(line,771,333,769,382);
            }
        }

        void PrepareFront() {
            using (var g = Graphics.FromImage(front))
            using (var leg = new GraphicsPath()) {
                g.TranslateTransform(-Front.X,-Front.Y);
                leg.AddBezier(747,430,753,408,774,394,798,377);
                leg.AddLines(new Point[]{new Point(798,377),new Point(810,369),
                    new Point(810,344),new Point(823,332),new Point(827,292),
                    new Point(942,292),new Point(942,393),new Point(836,393),new Point(827,400)});
                leg.AddBezier(827,400,805,428,787,461,769,482);
                leg.AddBezier(769,482,762,489,755,491,746,489);
                leg.AddBezier(746,489,741,472,742,445,747,430);
                leg.CloseFigure();
                g.SetClip(leg,CombineMode.Exclude);
                g.CompositingMode = CompositingMode.SourceCopy;
                g.FillRectangle(Brushes.Transparent,Front);
            }
        }

        void PrepareBody() {
            using (var g = Graphics.FromImage(body))
            using (var clear = new GraphicsPath())
            using (var tail = new GraphicsPath())
            using (var shade = new LinearGradientBrush(new Point(765,392),new Point(805,451),
                Color.FromArgb(240,233,247),Color.FromArgb(187,175,207)))
            using (var edge = new Pen(Color.FromArgb(68,46,73),2))
            using (var scale = new Pen(Color.FromArgb(135,135,116,156),1.5f)) {
                g.TranslateTransform(-Patch.X,-Patch.Y);
                g.SmoothingMode = SmoothingMode.AntiAlias;
                g.CompositingMode = CompositingMode.SourceCopy;
                clear.AddLines(new Point[]{new Point(722,218),new Point(941,218),
                    new Point(941,396),new Point(830,399),new Point(797,377),
                    new Point(806,365),new Point(786,355),new Point(756,355)});
                clear.AddBezier(756,355,749,350,756,346,762,343);
                clear.AddBezier(762,343,753,338,742,339,722,341);
                clear.CloseFigure();
                g.FillPath(Brushes.Transparent,clear);
                g.CompositingMode = CompositingMode.SourceOver;
                // Continue the existing scale rows only behind the moving shin.
                // The thigh, garter, skirt and the rounded knee remain fixed.
                tail.AddBezier(747,429,755,405,775,392,797,376);
                tail.AddBezier(797,376,813,381,819,396,831,400);
                tail.AddBezier(831,400,808,430,781,478,761,490);
                tail.AddBezier(761,490,778,471,773,444,747,429);
                tail.CloseFigure();
                g.FillPath(shade,tail);
                var state = g.Save();
                g.SetClip(tail,CombineMode.Intersect);
                for (int i=0;i<5;i++) {
                    int y=367+i*22;
                    g.DrawBezier(scale,746,y,784,y+7,800,y+18,838,y+54);
                    g.DrawBezier(scale,758+i*16,379,789+i*16,405,777+i*16,439,804+i*16,476);
                }
                g.Restore(state);
                g.DrawBezier(edge,795,376,807,383,818,390,828,403);
                g.DrawBezier(edge,747,429,773,444,778,471,760,487);
            }
        }

        static void Hinge(Graphics g, Bitmap part, Rectangle bounds, int x, int y, double degrees) {
            var state=g.Save();
            g.TranslateTransform(x,y);
            g.RotateTransform((float)degrees);
            g.DrawImage(part,bounds.X-x,bounds.Y-y,bounds.Width,bounds.Height);
            g.Restore(state);
        }

        internal void Draw(Graphics g, double t) {
            var state = g.Save();
            g.InterpolationMode = InterpolationMode.HighQualityBicubic;
            g.PixelOffsetMode = PixelOffsetMode.HighQuality;
            double phase = t*Math.PI/2;
            bool still = t%4 == 0;
            double swing = Math.Sin(phase), lag = 1-Math.Cos(phase);
            if (!still) Hinge(g,rear,Rear,751,416,8.8*swing-3.1*lag);
            var layer = g.Save();
            g.SetClip(cut,CombineMode.Intersect);
            g.DrawImage(still ? originalPatch : body,Patch);
            g.Restore(layer);
            if (!still) Hinge(g,front,Front,752,462,-9.5*swing-1.2*lag);
            g.Restore(state);
        }

        public void Dispose() {
            originalPatch.Dispose();
            body.Dispose();
            rear.Dispose();
            front.Dispose();
        }
    }
}
