using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Windows.Forms;
namespace CodexMonitor {
    sealed class Reading { public double? turnRate, turnCacheHitPercent; public long? turnInput,turnOutput; }
    static class Preview {
        static void Check(bool pass,string what) { if(!pass)throw new Exception(what); }
        static void Label(Graphics g,string s,float size,int x,int y,Color color,bool bold){
            using(var f=new Font("Microsoft YaHei UI",size,bold?FontStyle.Bold:FontStyle.Regular,GraphicsUnit.Pixel))
            using(var b=new SolidBrush(color))g.DrawString(s,f,b,x,y,StringFormat.GenericTypographic);
        }
        static Slot TestGeometry(int width,int shift) {
            var area=new Rectangle(shift,0,width,676);
            var input=new Rectangle(shift+28,584,width-56,41);
            var buttons=new[]{new Rectangle(shift+18,635,23,24),new Rectangle(shift+47,635,115,24),
                new Rectangle(shift+width-163,635,80,24),new Rectangle(shift+width-71,635,24,24),new Rectangle(shift+width-40,632,30,30)};
            Check(!ComposerLayout.Choose(area,new Rectangle[0],buttons,1).HasValue,"settings buttons must not look like a composer");
            Check(!ComposerLayout.Choose(area,new[]{new Rectangle(40,35,290,40)},buttons,1).HasValue,"settings search");
            Check(!ComposerLayout.Choose(area,new[]{input},new Rectangle[0],1).HasValue,"no toolbar");
            if(width>=600)Check(ComposerLayout.Choose(area,new Rectangle[0],buttons,1,new[]{buttons[3]}).HasValue,"confirmed composer action");
            var slot=ComposerLayout.Choose(area,new[]{input},buttons,1);
            Check(slot.HasValue,"slot missing");
            var s=slot.Value;
            Check(s.X>=shift+162 && s.X+s.Width<=shift+width-163,"overlapping controls");
            Check(s.MidY==647,"baseline");
            Check(s.ClampLeft(shift+width+100,194)+194<=s.Right && s.ClampLeft(shift-200,194)>=s.Left,"right dock must not cover the readout");
            return s;
        }
        static void Card(Graphics g,int y,bool dark,double hit,double speed,float dpi,int theme){
            var panel=dark?Color.FromArgb(23,23,28):Color.FromArgb(251,251,252);
            var fg=dark?Color.FromArgb(188,190,198):Color.FromArgb(77,82,92);
            var border=dark?Color.FromArgb(58,59,66):Color.FromArgb(216,218,222);
            g.ResetTransform();g.ScaleTransform(dpi,dpi);g.TranslateTransform(0,y);
            g.SmoothingMode=SmoothingMode.AntiAlias;g.TextRenderingHint=System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
            using(var fill=new SolidBrush(panel))
            using(var edge=new Pen(border,1))
            using(var p=new GraphicsPath()){
                p.AddArc(9,8,36,36,180,90);p.AddArc(747,8,36,36,270,90);
                p.AddArc(747,68,36,36,0,90);p.AddArc(9,68,36,36,90,90);p.CloseFigure();
                g.FillPath(fill,p);g.DrawPath(edge,p);
            }
            Label(g,"给 Codex 发送消息",13,29,25,Color.FromArgb(190,fg),false);
            using(var p=new Pen(fg,1.45f)){
                p.StartCap=p.EndCap=LineCap.Round;
                g.DrawLine(p,28,80,40,80);g.DrawLine(p,34,74,34,86);
                g.DrawLines(p,new[]{new Point(139,79),new Point(143,83),new Point(147,79)});
                g.DrawLines(p,new[]{new Point(695,79),new Point(699,83),new Point(703,79)});
            }
            Label(g,"GPT   高",12,58,72,fg,false);
            Label(g,"默认权限",12,630,72,fg,false);
            using(var b=new SolidBrush(dark?Color.White:Color.FromArgb(26,26,30)))
            using(var p=new Pen(dark?Color.Black:Color.White,1.8f)){
                g.FillEllipse(b,738,66,28,28);g.DrawLine(p,752,86,752,74);
                g.DrawLines(p,new[]{new Point(746,80),new Point(752,74),new Point(758,80)});
            }
            var slot=TestGeometry(792,0);
            using(var ink=InlineMeter.Paint(new Reading{turnRate=speed,turnCacheHitPercent=hit,turnInput=dark?128420:3684200,turnOutput=dark?3451:18658},dpi,InlineMeter.Normal,theme,false)){
                g.ResetTransform();
                g.DrawImageUnscaled(ink,(int)(slot.X*dpi),(int)((y+80-InlineMeter.Height/2)*dpi));
            }
        }
        [STAThread] static void Main() {
            foreach(int width in new[]{476,540,792,980})foreach(int shift in new[]{0,414,-1400})TestGeometry(width,shift);
            Check(InlineMeter.Percent(0)=="0.0%" && InlineMeter.Percent(null)=="—","no data");
            Check(InlineMeter.Rate(155.64)=="155.6","number");
            Check(InlineMeter.Count(0)=="0"&&InlineMeter.Count(null)=="—"&&InlineMeter.Count(128420)=="128K"&&InlineMeter.Count(2700000)=="2.7M","token counts");
            using(var cards=new Bitmap(1584,448))using(var g=Graphics.FromImage(cards)){
                g.Clear(Color.FromArgb(233,235,239));
                Card(g,0,true,60.1,155.6,2,1);Card(g,112,false,97.4,34.8,2,2);
                cards.Save("build/tests/meter-preview.png",ImageFormat.Png);
            }
            using(var cards=new Bitmap(792,112))using(var g=Graphics.FromImage(cards)){
                g.Clear(Color.FromArgb(12,12,16));Card(g,0,true,60.1,155.6,1,0);
                cards.Save("build/tests/meter-1x.png",ImageFormat.Png);
            }
            using(var matrix=new Bitmap(740,590))using(var g=Graphics.FromImage(matrix)){
                g.Clear(Color.FromArgb(23,23,28));int y=5;
                foreach(float dpi in new[]{1f,1.25f,1.5f,2f}) foreach(int w in new[]{350,280,100,64}) {
                    using(var bmp=InlineMeter.Paint(new Reading{turnRate=999.9,turnCacheHitPercent=100,turnInput=99900000,turnOutput=99900},dpi,w,1,false)){
                        int count=0;
                        for(int x=0;x<bmp.Width;x++)for(int z=0;z<bmp.Height;z++)if(bmp.GetPixel(x,z).A>0){
                            Check(x>0 && x<bmp.Width-1 && z>0 && z<bmp.Height-1,"clipped");count++;
                        }
                        Check(count>90 && count<bmp.Width*bmp.Height*.65,"transparent background");
                        g.DrawImageUnscaled(bmp,8,y);
                        y+=bmp.Height;
                    }
                }
                matrix.Save("build/tests/meter-scale.png",ImageFormat.Png);
            }
            using(var last=new Bitmap(400,148))using(var g=Graphics.FromImage(last)){
                g.Clear(Color.White);
                int y=8;
                foreach(int w in new[]{350,280,100,64}) {
                    using(var bmp=InlineMeter.Paint(new Reading{turnRate=155.6,turnCacheHitPercent=68.3,turnInput=12648,turnOutput=1884},1,w,2,false,true)){
                        g.DrawImageUnscaled(bmp,10,y);y+=34;
                    }
                }
                last.Save("build/tests/meter-previous.png",ImageFormat.Png);
            }
            Check(InlineMeter.Fit(279)==100 && InlineMeter.Fit(99)==64 && InlineMeter.Fit(280)==280,"narrow layout breakpoint");
            using(var preview=new Bitmap(704,288))using(var g=Graphics.FromImage(preview)){
                var reading=new Reading{turnRate=155.6,turnCacheHitPercent=99.3,turnInput=305489,turnOutput=2130};
                foreach(var dark in new[]{true,false}){
                    int x=dark?0:352;
                    using(var bg=new SolidBrush(dark?Color.FromArgb(22,22,27):Color.FromArgb(249,249,251)))g.FillRectangle(bg,x,0,352,288);
                    foreach(var width in new[]{100,64}){
                        var bar=new Point(x+(352-width)/2,width==100?103:247);
                        var origin=InlineMeter.DetailOrigin(bar,new Rectangle(x,0,352,288),width,1);
                        using(var bmp=InlineMeter.Paint(reading,1,width,dark?1:2,false,false,true,bar.X-origin.X))
                            g.DrawImageUnscaled(bmp,origin);
                    }
                }
                preview.Save("build/tests/meter-hover.png",ImageFormat.Png);
            }
            foreach(float dpi in new[]{1f,1.25f,1.5f,2f})foreach(int width in new[]{100,64}){
                var box=new Rectangle(-1300,50,(int)(448*dpi),(int)(550*dpi));
                foreach(int x in new[]{box.Left+5,box.Left+150,box.Right-(int)Math.Ceiling(width*dpi)-5}){
                    var pos=new Point(x,box.Bottom-72);
                    var origin=InlineMeter.DetailOrigin(pos,box,width,dpi);
                    var v=new Reading{turnRate=166.4,turnCacheHitPercent=71.5,turnInput=77777777,turnOutput=3333333};
                    using(var a=InlineMeter.Paint(v,dpi,width,2,false,false,true))
                    using(var b=InlineMeter.Paint(v,dpi,width,2,false,false,true,pos.X-origin.X)){
                        Check(box.Contains(new Rectangle(origin,b.Size)),"hover in bounds");
                        for(int i=0;i<a.Width;i+=3)for(int j=0;j<a.Height;j+=3)
                            Check(a.GetPixel(i,j).ToArgb()==b.GetPixel(i+pos.X-origin.X,j+pos.Y-origin.Y).ToArgb(),"rate moved on hover");
                    }
                }
            }
            using(var form=new TestLayer())
            using(var bmp=InlineMeter.Paint(new Reading{turnRate=31.5,turnCacheHitPercent=97.9,turnInput=56321,turnOutput=1041},1,350,1,false)){
                Check(InlineMeter.Present(form.Handle,bmp,new Point(-15000,-15000)),"Windows layered draw");
            }
            Console.WriteLine("Geometry, native layered drawing, formatting, and 16 DPI/width combinations OK");
        }
        sealed class TestLayer : Form {
            protected override CreateParams CreateParams{get{var p=base.CreateParams;p.ExStyle|=0x80000;return p;}}
        }
    }
}
