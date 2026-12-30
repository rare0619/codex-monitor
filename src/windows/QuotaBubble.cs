using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;
using System.Globalization;

namespace CodexMonitor {
    // Use a monotonic clock for transitions; quota resets use the real clock.
    sealed class PetMotion {
        double? target;
        double from,changed;
        float hoverFrom;
        double hoverStart;
        bool entered;
        static double Ease(double x){x=Math.Max(0,Math.Min(1,x));return x*x*(3-2*x);}
        double Amount(double t){return from+((target??0)-from)*Ease((t-changed)/1.15);}
        internal double? Level(double? value,double t,bool animated){
            if(target!=value){
                from=target.HasValue?Amount(t):0;
                changed=t;target=value;
            }
            if(!value.HasValue)return null;
            if(!animated){from=value.Value;changed=t-2;return value;}
            return Amount(t);
        }
        float Presence(double t){return (float)(hoverFrom+((entered?1:0)-hoverFrom)*Ease((t-hoverStart)/(entered ? .18 : .12)));}
        internal float Hover(bool inside,double t,bool animated){
            if(entered!=inside){
                hoverFrom=Presence(t);hoverStart=t;entered=inside;
            }
            if(!animated){hoverFrom=inside?1:0;hoverStart=t-1;return hoverFrom;}
            return Presence(t);
        }
    }

    sealed class PetMessage {
        internal string title,amount,forecast,budget,reset,sample;
        internal QuotaTone tone;
        static string Date(long ms){return DateTimeOffset.FromUnixTimeMilliseconds(ms).ToLocalTime().ToString("MM/dd HH:mm",CultureInfo.InvariantCulture);}
        internal static PetMessage Make(Reading data,long now,bool failed,bool refreshing){
            var m=new PetMessage();
            bool has=Crystal.Fraction(data,now).HasValue;
            bool old=failed||Crystal.Stale(data,now);
            if(!has){
                bool expired=data!=null&&data.reset>0&&now>=data.reset;
                m.title=expired?"等新的额度读数":failed?"暂时没读到额度":"正在看周额度";
                m.forecast=failed?"采集暂停了，右键可以刷新。":expired?"上个周期已结束，等下一次更新。":"等拿到读数，水晶球就会亮起来。";
                m.budget=data==null?"正在汇总本机用量…":"今日用量  "+InlineMeter.Count(data.today)+" Token";
                m.reset="单击我，查看完整用量";
                return m;
            }
            m.title=old?"上次还剩":"本周还剩";
            m.amount=Crystal.Percent(data.left/100);
            m.tone=Crystal.Tone(data.left/100);
            string source=data.source=="account"?"账号":"日志";
            if(old){
                m.forecast=failed?"采集暂停了，右键可以刷新。":"读数有些旧，先不做预测。";
                m.budget=data.asOf>0?source+"采样  "+Date(data.asOf):"正在等待新读数";
            }else{
                m.sample=source+" "+DateTimeOffset.FromUnixTimeMilliseconds(data.asOf).ToLocalTime().ToString("HH:mm:ss",CultureInfo.InvariantCulture);
                switch(data.state){
                    case "empty":m.forecast="这周的额度用完了，等重置吧。";break;
                    case "early":m.forecast="再观察一会儿，就能估算啦。";break;
                    case "risk":m.forecast=data.emptyAt>0&&data.emptyAt<=data.reset?"预计 "+Date((long)data.emptyAt)+" 用完。":"照这个速度，可能会提前用完。";break;
                    case "tight":m.forecast="刚好够用，记得留点余量。";break;
                    case "ok":m.forecast="照现在的用量，能撑到重置。";break;
                    default:m.forecast="还在估算能用多久。";break;
                }
                if(refreshing)m.forecast="正在更新用量…";
                m.budget=data.budget.HasValue&&data.left>0?"每天可用  "+data.budget.Value.ToString("0.0",CultureInfo.InvariantCulture)+"  个百分点":"今日用量  "+InlineMeter.Count(data.today)+" Token";
            }
            m.reset=Date(data.reset)+"  重置";
            return m;
        }
        internal string Key{get{return title+"|"+amount+"|"+tone+"|"+forecast+"|"+budget+"|"+reset+"|"+sample;}}
    }

    struct BubbleLayout {
        internal const int Width=256,Height=136;
        internal Rectangle area;
        internal bool onLeft;
        internal float tail;
        internal static BubbleLayout Place(Rectangle pet,Rectangle screen,float dpi,float reveal) {
            int w=(int)Math.Ceiling(Width*dpi),h=(int)Math.Ceiling(Height*dpi);
            int inset=(int)Math.Round(12*dpi);
            int mouth=pet.Top+(int)Math.Round(pet.Height*.37);
            int y=Math.Max(screen.Top,Math.Min(screen.Bottom-h,mouth-(int)Math.Round(Height*.61*dpi)));
            // Leave the hair and upturned shoes clear of the bubble.
            int lp=pet.Left+(int)Math.Round(pet.Height*.045),rp=pet.Right-(int)Math.Round(pet.Height*.045);
            bool left=lp-w>=screen.Left+inset || (rp+w>screen.Right-inset && lp-screen.Left>=screen.Right-rp);
            int x=left?lp-w:rp;
            x+=(left?1:-1)*(int)Math.Round((1-reveal)*7*dpi);
            x=Math.Max(screen.Left,Math.Min(screen.Right-w,x));
            return new BubbleLayout{area=new Rectangle(x,y,w,h),onLeft=left,tail=Math.Max(32,Math.Min(Height-32,(mouth-y)/dpi))};
        }
    }

    static class BubbleInk {
        static void Label(Graphics g,Font font,Brush ink,string text,float x,float mid){
            using(var f=new StringFormat(StringFormat.GenericTypographic)){
                f.LineAlignment=StringAlignment.Center;
                f.FormatFlags|=StringFormatFlags.NoWrap;
                g.DrawString(text,font,ink,new PointF(x,mid),f);
            }
        }
        static void Star(Graphics g,Brush ink,float x,float y,float size){
            using(var p=new GraphicsPath()){
                p.AddBezier(x,y-size,x+.14f*size,y-.27f*size,x+.29f*size,y-.1f*size,x+size,y);
                p.AddBezier(x+size,y,x+.25f*size,y+.13f*size,x+.14f*size,y+.24f*size,x,y+size);
                p.AddBezier(x,y+size,x-.14f*size,y+.27f*size,x-.29f*size,y+.1f*size,x-size,y);
                p.AddBezier(x-size,y,x-.29f*size,y-.14f*size,x-.14f*size,y-.26f*size,x,y-size);
                g.FillPath(ink,p);
            }
        }
        internal static Bitmap Paint(PetMessage m,BubbleLayout layout,float dpi,bool dark,float opacity){
            int w=layout.area.Width,h=layout.area.Height;
            // Render CJK strokes above the bitmap-font threshold on low-DPI displays.
            int factor=dpi<1.75f?2:1;
            int a=(int)Math.Round(255*Math.Max(0,Math.Min(1,opacity)));
            Color fg=dark?Color.FromArgb(246,244,255):Color.FromArgb(43,36,69);
            Color secondary=dark?Color.FromArgb(197,195,217):Color.FromArgb(101,94,126);
            Color accent=m.tone==QuotaTone.Red?(dark?Color.FromArgb(255,126,134):Color.FromArgb(193,20,49)):
                m.tone==QuotaTone.Orange?(dark?Color.FromArgb(255,175,77):Color.FromArgb(180,74,0)):
                (dark?Color.FromArgb(177,170,255):Color.FromArgb(101,74,204));
            var bmp=new Bitmap(w*factor,h*factor,PixelFormat.Format32bppPArgb);
            using(var g=Graphics.FromImage(bmp))
            using(var titleFont=new Font("Microsoft YaHei UI",14.5f,FontStyle.Bold,GraphicsUnit.Pixel))
            using(var bodyFont=new Font("Microsoft YaHei UI",13f,FontStyle.Regular,GraphicsUnit.Pixel))
            using(var fineFont=new Font("Microsoft YaHei UI",12f,FontStyle.Regular,GraphicsUnit.Pixel))
            using(var sampleFont=new Font("Microsoft YaHei UI",11f,FontStyle.Regular,GraphicsUnit.Pixel))
            using(var pctFont=new Font("Segoe UI",24.5f,FontStyle.Bold,GraphicsUnit.Pixel))
            using(var main=new SolidBrush(Color.FromArgb(a,fg)))
            using(var sub=new SolidBrush(Color.FromArgb(a,secondary)))
            using(var tint=new SolidBrush(Color.FromArgb(a,accent)))
            using(var line=new Pen(Color.FromArgb(a,accent),1.25f))
            using(var border=new Pen(Color.FromArgb(a,dark?Color.FromArgb(88,81,116):Color.FromArgb(218,211,241)),1))
            using(var shape=new GraphicsPath()){
                g.SmoothingMode=SmoothingMode.AntiAlias;g.PixelOffsetMode=PixelOffsetMode.HighQuality;
                g.TextRenderingHint=TextRenderingHint.AntiAliasGridFit;
                g.ScaleTransform(dpi*factor,dpi*factor);
                float x=layout.onLeft?6:19;
                float y=layout.tail;
                shape.AddArc(6,5,34,34,180,90);shape.AddArc(203,5,34,34,270,90);
                shape.AddBezier(237,y-12,237,y-6,244,y-3,250,y);
                shape.AddBezier(250,y,244,y+3,237,y+6,237,y+12);
                shape.AddArc(203,93,34,34,0,90);shape.AddArc(6,93,34,34,90,90);shape.CloseFigure();
                if(!layout.onLeft)using(var flip=new Matrix(-1,0,0,1,BubbleLayout.Width,0))shape.Transform(flip);
                using(var shadow=new Pen(Color.FromArgb(a/26,20,8,51),6)){
                    var save=g.Save();g.TranslateTransform(0,2);g.DrawPath(shadow,shape);g.Restore(save);
                }
                var c1=dark?Color.FromArgb(42,39,59):Color.White;
                var c2=dark?Color.FromArgb(32,30,47):Color.FromArgb(246,244,255);
                using(var fill=new LinearGradientBrush(new RectangleF(0,0,256,136),Color.FromArgb(a,c1),Color.FromArgb(a,c2),70f))g.FillPath(fill,shape);
                g.DrawPath(border,shape);
                Label(g,titleFont,main,m.title,x+17,30);
                if(m.amount!=null)Label(g,pctFont,tint,m.amount,x+85,29.3f);
                Star(g,tint,x+203,28,7);Star(g,tint,x+212,21,3.3f);
                Label(g,bodyFont,main,m.forecast,x+17,55);
                line.StartCap=line.EndCap=LineCap.Round;
                g.DrawArc(line,x+18,77,12,12,149,242);g.DrawLine(line,x+24,83,x+27,80);
                Label(g,fineFont,sub,m.budget,x+38,83);
                g.DrawEllipse(line,x+18,98,12,12);g.DrawLines(line,new[]{new PointF(x+24,100.7f),new PointF(x+24,104),new PointF(x+26.6f,105.5f)});
                Label(g,fineFont,sub,m.reset,x+38,104);
                if(m.sample!=null)Label(g,sampleFont,sub,m.sample,x+149,104);
            }
            if(factor==1)return bmp;
            var result=new Bitmap(w,h,PixelFormat.Format32bppPArgb);
            using(bmp)using(var g=Graphics.FromImage(result)){
                g.CompositingMode=CompositingMode.SourceCopy;
                g.PixelOffsetMode=PixelOffsetMode.HighQuality;
                g.InterpolationMode=InterpolationMode.Bilinear;
                g.DrawImage(bmp,0,0,w,h);
            }
            return result;
        }
    }
}
