using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
namespace CodexMonitor {
    sealed class Reading {
        public long at {get;set;}public long asOf {get;set;}public long reset {get;set;}
        public double? left {get;set;}public double? budget {get;set;}
        public string source {get;set;}
        public string state{get;set;}public string label{get;set;}
        public double? emptyAt{get;set;}public long today{get;set;}
        public double? turnRate{get;set;}public double? turnCacheHitPercent{get;set;}public long? turnInput{get;set;}public long? turnOutput{get;set;}
    }
    static class Preview {
        static void Check(bool ok,string label){if(!ok){Console.Error.WriteLine("FAILED "+label);throw new Exception(label);}}
        static int CountPixels(Bitmap image,double left,double top,double right,double bottom,Func<Color,bool> match){
            int n=0;
            for(int y=(int)(image.Height*top);y<image.Height*bottom;y++)
                for(int x=(int)(image.Width*left);x<image.Width*right;x++)
                    if(match(image.GetPixel(x,y)))n++;
            return n;
        }
        static void CheckPaint(Bitmap image,QuotaTone tone,double? level,string label){
            // Count solid outline pixels, allowing for antialiasing and the glass behind them.
            var ink=tone==QuotaTone.Red?Color.FromArgb(179,23,53):
                tone==QuotaTone.Orange?Color.FromArgb(182,76,0):Color.FromArgb(63,52,136);
            int outline=CountPixels(image,.25,.56,.65,.75,p=>Math.Abs(p.R-ink.R)<28 &&
                Math.Abs(p.G-ink.G)<28 && Math.Abs(p.B-ink.B)<28);
            Check(level.HasValue?outline>12:outline==0,"readout color "+label+" pixels="+outline);
            if(!level.HasValue||level==0){
                int rim=CountPixels(image,.36,.92,.54,.964,p=>p.R>p.G+55 && p.R>p.B+35);
                Check(level.HasValue?rim>12:rim==0,"red rim only on measured zero "+label+" pixels="+rim);
                return;
            }
            // Sample below the lowest nonempty waterline, away from the text and rim.
            int water=CountPixels(image,.38,.885,.52,.914,p=>tone==QuotaTone.Normal?p.B>p.R+50:
                tone==QuotaTone.Orange?p.R>p.G+25 && p.G>p.B+25:p.R>p.G+55 && p.B>=p.G);
            Check(water>50,"liquid color "+label+" pixels="+water);
        }
        static void CheckQuotaColors(byte[] art,long now){
            double?[] percentages={20,19.9,10,9.9,0,100,null};
            var expected=new[]{QuotaTone.Normal,QuotaTone.Orange,QuotaTone.Orange,QuotaTone.Red,
                QuotaTone.Red,QuotaTone.Normal,QuotaTone.Normal};
            const int height=186;
            int width=Crystal.WidthAt(height);
            using(var c=new Crystal(height,art))
            using(var strip=new Bitmap(5*width,height))
            using(var g=Graphics.FromImage(strip)){
                g.Clear(Color.FromArgb(247,247,250));
                for(int i=0;i<percentages.Length;i++){
                    var data=new Reading{asOf=now,reset=now+86400000,left=percentages[i]};
                    double? reading=Crystal.Fraction(data,now);
                    string label=Crystal.Percent(reading)??"unknown";
                    Check(Crystal.Tone(reading)==expected[i],"quota threshold "+label);
                    var message=PetMessage.Make(data,now,false,false);
                    Check(message.tone==expected[i] && message.amount==Crystal.Percent(reading),"bubble tone "+label);
                    using(var frame=c.Frame(reading,0,0,false)){
                        CheckPaint(frame,expected[i],reading,label);
                        if(i<5)g.DrawImageUnscaled(frame,i*width,0);
                    }
                    if(!reading.HasValue)continue;
                    // During easing the old water level may still be in another color band.
                    double level=expected[i]==QuotaTone.Normal ? .099 : .52;
                    using(var easing=c.Frame(level,0,0,false,reading))
                        CheckPaint(easing,expected[i],level,"transition to "+label);
                }
                strip.Save("build/tests/quota-colors.png",ImageFormat.Png);
            }
        }
        static void CheckMotion(Crystal c){
            using(var rest=c.Frame(.52,0,0,false))
            using(var a=c.Frame(.52,1,0,false))
            using(var b=c.Frame(.52,3,0,false))
            using(var blink=c.Frame(.52,4.72,0,false))
            using(var still=c.Frame(.52,0,0,false)){
                int entered=0,left=0,near=0,far=0,eyes=0;
                for(int y=0;y<rest.Height;y++)for(int x=0;x<rest.Width;x++){
                    Color p=rest.GetPixel(x,y),u=a.GetPixel(x,y),v=b.GetPixel(x,y);
                    Check(p==still.GetPixel(x,y),"rest pose restored");
                    if(y>rest.Height*.8&&x>rest.Width*.69){
                        if(u.A>130 && v.A==0)left++;
                        if(u.A==0 && v.A>130)entered++;
                    }
                    if(Math.Abs(u.A-v.A)>100 || Math.Abs(p.A-u.A)>100){
                        if(x>rest.Width*.8&&y<rest.Height*.41)near++;
                        else if(x>rest.Width*.68&&y<rest.Height*.32)far++;
                    }
                    if(x>rest.Width*.245&&x<rest.Width*.39&&y>rest.Height*.28&&y<rest.Height*.375&&
                       blink.GetPixel(x,y).R>p.R+50)eyes++;
                }
                Console.WriteLine("{0}px: curl {1}/{2}, feet {3}/{4}, blink {5}",rest.Height,entered,left,near,far,eyes);
                Check(entered>4&&left>4,"tail moves");
                Check(near>15&&far>15,"both legs move");
                Check(eyes>5,"eyes close");
            }
        }
        static void SessionPreview(byte[] art){
            var items=new[]{
                new SessionNotice{title="整理示例用量报告",state="completed"},
                new SessionNotice{title="调整白龙浮窗动画",state="running"}
            };
            using(var canvas=new Bitmap(728,492))
            using(var g=Graphics.FromImage(canvas))
            using(var pet=new Crystal(320,art)){
                for(int i=0;i<2;i++){
                    bool dark=i==1;
                    var desktop=new Rectangle(i*364,0,364,492);
                    var bounds=new Rectangle(desktop.Left+22,152,320,320);
                    var stack=SessionLayout.Place(bounds,Rectangle.Inflate(desktop,-20,0),1.25f,items.Length,0);
                    Check(stack.above && stack.rows.Length==2 && !bounds.IntersectsWith(stack.area),"session preview placement");
                    using(var fill=new SolidBrush(dark?Color.FromArgb(26,25,37):Color.FromArgb(245,244,251)))
                        g.FillRectangle(fill,desktop);
                    using(var avatar=pet.Frame(dark ? .16 : .82,1.4,0,false))g.DrawImageUnscaled(avatar,bounds.Location);
                    using(var messages=SessionBubbles.Paint(stack,items,dark,3))g.DrawImageUnscaled(messages,stack.area.Location);
                }
                canvas.Save("build/tests/session-bubbles.png",ImageFormat.Png);
            }
        }
        static void Gallery(byte[] art,bool portrait){
            // Eight seconds, rendered from the production clock, water and bubble.
            const int N=160;
            int H=portrait?492:284,W=portrait?364:356+Crystal.WidthAt(250);
            var screen=new Rectangle(0,0,W,H);
            var pos=portrait?new Rectangle(22,152,320,320):new Rectangle(332,17,Crystal.WidthAt(250),250);
            var notices=new[]{new SessionNotice{title="整理本周用量报告",state="running"},
                new SessionNotice{title="调整白龙浮窗动画",state="running"}};
            var stack=SessionLayout.Place(pos,new Rectangle(20,0,324,H),1.25f,2,0);
            long now=new DateTimeOffset(2026,12,29,12,35,0,TimeSpan.FromHours(8)).ToUnixTimeMilliseconds();
            var calm=new Reading{asOf=now,left=82,reset=now+5*86400000+10800000,budget=16,state="ok"};
            var low=new Reading{asOf=now,left=13,reset=calm.reset,budget=2.54,state="risk",emptyAt=now+31020000};
            var motion=new PetMotion();
            motion.Level(.82,-2,true);motion.Hover(true,-1,true);
            using(var c=new Crystal(pos.Height,art))
            using(var output=Console.OpenStandardOutput())
            using(var frame=new Bitmap(W,H,PixelFormat.Format32bppArgb))
            using(var bg=new System.Drawing.Drawing2D.LinearGradientBrush(screen,Color.FromArgb(31,31,46),Color.FromArgb(22,21,31),32f)){
                var pixels=new byte[W*H*4];
                for(int i=0;i<N;i++){
                    double t=i/20.0;
                    var data=!portrait&&t>=2.3&&t<6.3?low:calm;
                    float hover=portrait?0:motion.Hover(t<2||t>=3.75&&t<6||t>=7.65,t,true);
                    double? fraction=motion.Level(Crystal.Fraction(data,now),t,true);
                    using(var g=Graphics.FromImage(frame)){
                        g.FillRectangle(bg,screen);
                        using(var img=c.Frame(fraction,t,hover,false,Crystal.Fraction(data,now)))g.DrawImageUnscaled(img,pos.Location);
                        if(portrait){
                            if(t>=2.25)notices[0].state="completed";
                            using(var bubbles=SessionBubbles.Paint(stack,notices,true,(i/2)%12))
                                g.DrawImageUnscaled(bubbles,stack.area.Location);
                        }
                        if(hover>.01f){
                            var layout=BubbleLayout.Place(pos,screen,1.25f,hover);
                            using(var msg=BubbleInk.Paint(PetMessage.Make(data,now,false,false),layout,1.25f,true,hover))
                                g.DrawImageUnscaled(msg,layout.area.Location);
                        }
                    }
                    var bits=frame.LockBits(screen,ImageLockMode.ReadOnly,PixelFormat.Format32bppArgb);
                    try{System.Runtime.InteropServices.Marshal.Copy(bits.Scan0,pixels,0,pixels.Length);}
                    finally{frame.UnlockBits(bits);}
                    output.Write(pixels,0,pixels.Length);
                }
            }
        }
        static void Main(string[] args){
            byte[] art=File.ReadAllBytes(Path.Combine("assets",Crystal.Artwork));
            if(args.Length==1&&(args[0]=="--frames"||args[0]=="--portrait")){Gallery(art,args[0]=="--portrait");return;}
            var watch=Stopwatch.StartNew();
            Check(Crystal.Percent(0)=="0%" && Crystal.Percent(1)=="100%" && Crystal.Percent(.935)=="93.5%","percent format");
            Check(Crystal.Percent(.09999)=="<10%" && Crystal.Percent(.19999)=="<20%" &&
                Crystal.Percent(.99999)=="<100%" && Crystal.Percent(.00001)=="<0.1%","rounding preserves quota bands");
            Check(Crystal.Percent(null)==null && Crystal.Percent(double.NaN)==null && Crystal.Percent(-.01)==null && Crystal.Percent(1.01)==null,"unknown is blank");
            for(int i=0;i<=100;i++)Check(Crystal.Percent(i/100.0)==i.ToString()+"%","whole percentages");
            var motion=new PetMotion();
            Check(motion.Level(.6,0,true)==0 && Math.Abs(motion.Level(.6,2,true).Value-.6)<1e-6,"initial fill");
            Check(motion.Level(.3,2,true)==.6 && motion.Level(.3,3,true)>.3 && motion.Level(.3,4,true)==.3,"smooth changes");
            Check(motion.Hover(true,1,true)==0&&motion.Hover(true,1.5,true)==1&&motion.Hover(false,2,true)==1&&motion.Hover(false,2.5,true)==0,"hover only");
            var clock=new DateTimeOffset(2026,12,29,12,35,0,TimeSpan.FromHours(8)).ToUnixTimeMilliseconds();
            CheckQuotaColors(art,clock);
            SessionPreview(art);
            var reading=new Reading{asOf=clock,left=95,reset=clock+6*86400000+72000000,budget=13.8,state="early"};
            var risk=new Reading{asOf=clock,left=16,reset=reading.reset,budget=2.3,state="risk",emptyAt=clock+86400000+600000};
            var legacy=PetMessage.Make(reading,clock,false,false);
            Check(legacy.amount=="95%" && legacy.sample.StartsWith("日志 "),"legacy log quota");
            reading.source="account";
            var live=PetMessage.Make(reading,clock,false,false);
            Check(live.sample.StartsWith("账号 ") && live.Key!=legacy.Key,"account source invalidates the old bubble");
            reading.asOf=clock+1000;
            Check(PetMessage.Make(reading,clock+1000,false,false).Key!=live.Key,"new account sample even with the same percentage");
            reading.asOf=clock;
            var stale=PetMessage.Make(reading,clock+1800001,false,false);
            Check(stale.title=="上次还剩" && stale.budget.StartsWith("账号采样"),"stale sample keeps its source");
            var expired=PetMessage.Make(reading,reading.reset,false,false);
            Check(expired.amount==null && expired.sample==null && Crystal.Fraction(reading,reading.reset)==null,"expiry");
            Check(Crystal.Fraction(new Reading{reset=clock+10000,left=0},clock)==0,"valid depleted quota");
            Check(Crystal.Fraction(new Reading{reset=clock+10000,left=-1},clock)==null,"negative rejected");
            Check(Crystal.Fraction(new Reading{reset=clock+10000,left=101},clock)==null,"over 100 rejected");
            Check(Crystal.Fraction(new Reading{reset=clock+10000,left=double.NaN},clock)==null,"NaN rejected");
            foreach(var dpi in new[]{1f,1.25f,1.5f,1.75f,2f}){
                var desk=new Rectangle(-1920,0,1920,1080);
                foreach(int size in new[]{138,186,250}){
                    int px=(int)Math.Round(size*dpi),wide=Crystal.WidthAt(px);
                    foreach(int x in new[]{desk.Left,desk.Right-wide})foreach(int y in new[]{desk.Top,desk.Bottom-px}){
                        var layout=BubbleLayout.Place(new Rectangle(x,y,wide,px),desk,dpi,1);
                        Check(desk.Contains(layout.area) && layout.onLeft==(x!=desk.Left),"DPI and monitor corner");
                    }
                }
            }
            foreach(int height in new[]{138,186,250}){
                using(var sprite=new Crystal(height,art)){
                    CheckMotion(sprite);
                    for(int frame=0;frame<64;frame++)foreach(float hover in new[]{0f,1f}){
                        double time=frame*.125;
                        using(var img=sprite.Frame(.52,time,hover,false)){
                            Check(img.Width==height && img.Height==height,"square sprite");
                            Check(img.GetPixel((int)(height*.85),(int)(height*.55)).A>=180,"tail scales");
                            Check(CountPixels(img,.68,.19,.84,.327,p=>p.A>160)>height*height*.002,"rear shoe and stocking");
                            Check(CountPixels(img,.79,.25,.99,.43,p=>p.A>160)>height*height*.002,"near shoe and stocking");
                            for(int pos=0;pos<img.Height;pos++)
                                Check(img.GetPixel(0,pos).A==0 && img.GetPixel(img.Width-1,pos).A==0,"no clipping on sides");
                            for(int pos=0;pos<img.Width;pos++)
                                Check(img.GetPixel(pos,0).A==0 && img.GetPixel(pos,img.Height-1).A==0,"no clipping on top or bottom "+height+"/"+time+"/"+hover+" @ "+pos);
                        }
                    }
                }
            }
            int halfWidth=Crystal.WidthAt(200)+284;
            using(var proof=new Bitmap(halfWidth*2,252))
            using(var g=Graphics.FromImage(proof))using(var artRenderer=new Crystal(200,art)){
                g.Clear(Color.FromArgb(248,248,251));
                foreach(var dark in new[]{false,true}){
                    var screen=new Rectangle(dark?halfWidth:0,0,halfWidth,252);
                    if(dark)using(var bg=new SolidBrush(Color.FromArgb(25,24,31)))g.FillRectangle(bg,screen);
                    var pet=new Rectangle(dark?halfWidth+18:266,24,Crystal.WidthAt(200),200);
                    var layout=BubbleLayout.Place(pet,screen,1f,1);
                    Check(layout.onLeft==!dark && screen.Contains(layout.area),"edge");
                    var data=dark?risk:reading;
                    using(var img=artRenderer.Frame(data.left/100,1.8,1,false))g.DrawImageUnscaled(img,pet.Location);
                    using(var bubble=BubbleInk.Paint(PetMessage.Make(data,clock,false,false),layout,1,dark,1))
                        g.DrawImageUnscaled(bubble,layout.area.Location);
                }
                proof.Save("build/tests/hover-dragon.png",ImageFormat.Png);
            }
            using(var c=new Crystal(220,art)){
                for(int i=0;i<=100;i++)for(int phase=0;phase<12;phase++){
                    c.Surface(i/100.0,phase*.3);
                    Check(Math.Abs(c.VisibleFraction()-i/100.0)<.00001,"area");
                }
                // Check pixels in the painted glass, not a fixed surface height.
                // The amount of glass hidden by sleeves depends on the posture.
                using(var filled=c.Frame(1,0,0,false))
                using(var clear=c.Frame(null,0,0,false)){
                    int mid=(int)Math.Round(filled.Width*.46);
                    int top=(int)Math.Round(filled.Height*.455);
                    for(int i=0;i<12;i++)using(var almost=c.Frame(.95,i*.3,0,false)){
                        Check(almost.GetPixel(mid,top).R>filled.GetPixel(mid,top).R+30,"95% leaves glass beside sleeve");
                    }
                    foreach(var point in new[]{new PointF(.26f,.50f),new PointF(.39f,.52f),new PointF(.325f,.337f),
                        new PointF(.65f,.43f),new PointF(.85f,.555f),new PointF(.75f,.263f),new PointF(.85f,.335f)}){
                        int px=(int)Math.Round(filled.Width*point.X),py=(int)Math.Round(filled.Height*point.Y);
                        Check(clear.GetPixel(px,py)==filled.GetPixel(px,py) && filled.GetPixel(px,py).A>220,"character in front of water "+point);
                    }
                }
                Check(Crystal.Fraction(null,0)==null,"no data");
                Check(Crystal.Fraction(new Reading{left=95,reset=5},7)==null,"reset");
                Check(Crystal.Fraction(new Reading{left=95,reset=7},5)==.95,"fraction");
                using(var plate=new Bitmap(5*Crystal.WidthAt(220),440))using(var g=Graphics.FromImage(plate)){
                    g.Clear(Color.FromArgb(247,247,250));
                    using(var b=new SolidBrush(Color.FromArgb(25,25,32)))g.FillRectangle(b,0,220,plate.Width,220);
                    for(int k=0;k<10;k++)using(var bmp=c.Frame(new double[]{0,.14,.5,.95,1}[k%5],k==7?4.72:k*.39f,0,false)){
                        Check(bmp.GetPixel(0,0).A==0&&bmp.GetPixel(bmp.Width-1,219).A==0,"alpha");
                        g.DrawImageUnscaled(bmp,bmp.Width*(k%5),220*(k/5));
                    }
                    plate.Save("build/tests/levels.png",ImageFormat.Png);
                }
            }
            using(var c=new Crystal(320,art))using(var portrait=c.Frame(.82,1.4,0,false))
                portrait.Save(Path.Combine("build","tests",Crystal.Artwork),ImageFormat.Png);
            using(var c=new Crystal(430,art))
            using(var normal=c.Frame(.68,2.1,1,false))
            using(var blink=c.Frame(.94,4.72,1,false))
            using(var plate=new Bitmap(normal.Width*2,430))using(var g=Graphics.FromImage(plate)){
                g.Clear(Color.FromArgb(32,33,42));g.DrawImageUnscaled(normal,0,0);g.DrawImageUnscaled(blink,normal.Width,0);
                plate.Save("build/tests/orb-detail.png",ImageFormat.Png);
            }
            using(var proof=new Bitmap(5*Crystal.WidthAt(250),138+186+250))using(var g=Graphics.FromImage(proof)){
                g.Clear(Color.FromArgb(247,247,250));
                int row=0;
                foreach(int size in new[]{138,186,250}){
                    using(var c=new Crystal(size,art)){
                        double?[] levels={null,0,.095,.5,1};
                        for(int i=0;i<levels.Length;i++){
                            using(var img=c.Frame(levels[i],2,0,false))g.DrawImageUnscaled(img,Crystal.WidthAt(250)*i+(Crystal.WidthAt(250)-img.Width)/2,row);
                        }
                    }
                    row+=size;
                }
                proof.Save("build/tests/crystal-sizes.png",ImageFormat.Png);
            }
            using(var c=new Crystal(186,art)){
                using(var blank=c.Frame(null,0,0,false))
                using(var first=c.Frame(null,0,0,false,.92))
                using(var cleared=c.Frame(null,0,0,false,null)){
                    int changed=0;
                    for(int y=0;y<blank.Height;y++)for(int x=0;x<blank.Width;x++){
                        var source=blank.GetPixel(x,y);
                        if(first.GetPixel(x,y)!=source)changed++;
                        Check(cleared.GetPixel(x,y)==source,"stale digits cleared");
                    }
                    Check(changed>100,"number visible during liquid transition");
                }
                var cost=Stopwatch.StartNew();
                for(int i=0;i<100;i++)using(var v=c.Frame(.95,i/25.0,0,false)){}
                Console.WriteLine("100 frames in {0} ms",cost.ElapsedMilliseconds);
            }
            Console.WriteLine("OK 1212 area samples and live state in {0} ms",watch.ElapsedMilliseconds);
        }
    }
}
