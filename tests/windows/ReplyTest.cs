using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;
using System.Linq;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using System.Threading.Tasks;
namespace CodexMonitor {
    static class ReplyTest {
        static void Check(bool ok,string what){if(!ok)throw new Exception(what);}
        static ReplyUsage Turn(int minute,int s,long t){
            return new ReplyUsage{end=new DateTimeOffset(2026,12,29,11,minute,s,TimeZoneInfo.Local.GetUtcOffset(new DateTime(2026,12,29))).ToUnixTimeMilliseconds(),
               total=t,hit=99.6,usd=12.6922552};
        }
        static ReplyLayout.Anchor Clock(int y,string text){
            return new ReplyLayout.Anchor{area=new Rectangle(128,y,31,14),clock=text};
        }
        internal static void Match(){
            var one=Turn(44,3,100);var two=Turn(44,21,200);var three=Turn(45,4,300);
            var first=Clock(50,"11:44");var second=Clock(115,"11:44");var third=Clock(180,"11:45");
            var turns=new[]{one,two,three};
            ReplyLayout.Bind(new List<ReplyLayout.Anchor>{first,third},turns);
            Check(first.usage==null && third.usage==three,"do not mislabel ambiguous times");
            ReplyLayout.Bind(new List<ReplyLayout.Anchor>{third,first,second},turns);
            Check(first.usage==one&&second.usage==two&&third.usage==three,"ordered same-minute rows");
            var icons=new[]{new Rectangle(11,45,22,24),new Rectangle(39,45,22,24),new Rectangle(67,45,22,24),new Rectangle(95,45,22,24)};
            Check(ReplyLayout.HasActions(first.area,icons,1),"toolbar alignment");
            Check(!ReplyLayout.HasActions(first.area,icons.Take(2),1),"ignore timestamps in text");
            Check(!ReplyLayout.HasActions(second.area,icons,1),"wrong row");
            Check(ReplyLayout.AsClock("11:44")=="11:44" && ReplyLayout.AsClock("2:44 PM")=="14:44" && ReplyLayout.AsClock("test")==null,"valid time");
            Check(ReplyInk.Tokens(13954917)=="13.95M"&&ReplyInk.Tokens(57)=="57","compact tokens");
            Check(ReplyInk.Money(one)=="≈$12.69","price");
            two.missing=1;Check(ReplyInk.Money(two).EndsWith("*"),"partial price");two.usd=null;
            Check(ReplyInk.Money(two)=="未计价","no price");
            foreach(float dpi in new[]{1f,1.25f,1.5f,2f})foreach(int space in new[]{200,260,380}){
                using(var bmp=ReplyInk.Paint(Turn(44,25,13954917),(int)Math.Ceiling(space*dpi),dpi,false)){
                    Check(bmp!=null&&bmp.Width<=Math.Ceiling(space*dpi),"width fit");
                    for(int y=0;y<bmp.Height;y++)Check(bmp.GetPixel(0,y).A==0 && bmp.GetPixel(bmp.Width-1,y).A==0,"horizontal clipping");
                }
            }
            Console.WriteLine("OK per-turn matching, ambiguous timestamps, partial pricing, 12 width/dpi cases");
            AgentCases();
            Preview();
        }
        internal static AgentUsage[] Agents(){
            return new[]{
                new AgentUsage{label="主代理",input=92400,output=5400,cached=69300,total=97800,hit=75,usd=1.26},
                new AgentUsage{label="diagnosis",input=18600,output=1600,cached=9300,total=20200,hit=50,usd=.37},
                new AgentUsage{label="review",input=9000,output=3000,cached=7200,total=12000,hit=80,usd=.19}
            };
        }
        static void AgentCases(){
            var agents=Agents();
            Check(!AgentUsage.Combined(null)&&!AgentUsage.Combined(new[]{agents[0]})&&AgentUsage.Combined(agents),"opt-in detail rows");
            var sum=AgentUsage.Sum(agents);
            Check(sum.total==130000 && sum.input==120000 && sum.output==10000 && sum.hit==71.5,"weighted agent totals");
            Check(ReplyInk.Money(sum.usd,sum.missing)=="≈$1.82","sum of agent charges");
            var unknown=Agents();
            unknown[1].cached=null;unknown[1].usd=null;
            var partial=AgentUsage.Sum(unknown);
            Check(partial.hit==null && ReplyInk.Money(partial.usd,partial.missing)=="≈$1.45*","unknown cache and partial price");
            var reply=new ReplyUsage{agents=agents,total=sum.total,hit=sum.hit,usd=sum.usd};
            foreach(float dpi in new[]{1f,1.25f,1.5f,2f}){
                using(var bar=InlineMeter.Paint(new Reading{turnRate=58.7},dpi,100,2,false,false,true,88,true))
                    Check(bar.Width==(int)Math.Ceiling(100*dpi) && bar.Height==(int)Math.Ceiling(24*dpi),"no second narrow popup");
                using(var footer=ReplyInk.Paint(reply,(int)(112*dpi),dpi,false))
                    Check(footer!=null && footer.Width<=112*dpi,"compact combined total still has a hover target");
                foreach(int width in new[]{320,480,800})foreach(int y in new[]{0,112,226}){
                    var client=new Rectangle(-1920,-330,(int)(width*dpi),(int)(250*dpi));
                    var target=new Rectangle(client.Right-(int)(122*dpi),client.Top+(int)(y*dpi),(int)(122*dpi),(int)(24*dpi));
                    int shown=0;
                    for(int p=0;p<18;p++){
                        var box=AgentLayout.Place(target,client,dpi,17,p*4500);
                        Check(client.Contains(box.area)&&!box.area.IntersectsWith(target),"table stays inside host and off target");
                        Check(box.page==p && box.first==shown,"agent page order");
                        shown+=box.count;
                        if(p+1==box.pages){Check(shown==(box.summary?17:18),"all agents and summary accessible");break;}
                    }
                }
            }
            using(var canvas=new Bitmap(1280,430))
            using(var g=Graphics.FromImage(canvas)){
                var live=new Reading{turnRate=58.7,turnInput=sum.input,turnOutput=sum.output,turnCacheHitPercent=sum.hit,agents=agents};
                foreach(bool dark in new[]{true,false}){
                    var screen=dark?new Rectangle(0,0,790,430):new Rectangle(790,0,490,430);
                    using(var bg=new SolidBrush(dark?Color.FromArgb(22,22,26):Color.FromArgb(246,247,250)))g.FillRectangle(bg,screen);
                    using(var bar=dark?InlineMeter.Paint(live,1.5f,350,1,false,false,true,-1,true):ReplyInk.Paint(reply,460,1.5f,false)){
                        var row=new Rectangle(new Point(screen.X+(screen.Width-bar.Width)/2,screen.Bottom-68),bar.Size);
                        g.DrawImageUnscaled(bar,row.Location);
                        var box=AgentLayout.Place(row,screen,1.5f,agents.Length,0);
                        Check(box.summary && box.count==agents.Length && box.compact!=dark,"both agent table layouts");
                        using(var bitmap=AgentTip.Paint(box,agents,dark,false)){
                            Check(bitmap.Size==box.area.Size && bitmap.GetPixel(0,0).A==0,"transparent rounded corners");
                            g.DrawImageUnscaled(bitmap,box.area.Location);
                        }
                    }
                }
                canvas.Save("build/tests/agent-usage.png",ImageFormat.Png);
            }
            Console.WriteLine("OK combined agent totals, pricing, narrow and wide layouts, pagination at four DPI scales");
        }
        static void Preview(){
            using(var canvas=new Bitmap(920,236))
            using(var g=Graphics.FromImage(canvas)){
                g.Clear(Color.White);
                for(int i=0;i<2;i++){
                    bool dark=i==1;
                    int y=i*118;
                    using(var bg=new SolidBrush(dark?Color.FromArgb(24,24,27):Color.White))
                    using(var tint=new SolidBrush(dark?Color.FromArgb(154,155,160):Color.FromArgb(128,131,137)))
                    using(var pen=new Pen(tint,1.1f))
                    using(var font=new Font("Segoe UI",11.5f,FontStyle.Regular,GraphicsUnit.Pixel)){
                        g.FillRectangle(bg,0,y,920,118);
                        var state=g.Save();g.TranslateTransform(0,y);g.ScaleTransform(2,2);
                        g.SmoothingMode=SmoothingMode.AntiAlias;pen.LineJoin=LineJoin.Round;pen.StartCap=pen.EndCap=LineCap.Round;
                        g.DrawRectangle(pen,17,27,8,9);g.DrawLines(pen,new[]{new Point(21,25),new Point(21,23),new Point(29,23),new Point(29,32),new Point(27,32)});
                        g.DrawPolygon(pen,new[]{new Point(46,28),new Point(49,27),new Point(51,22),new Point(53,23),new Point(53,27),new Point(58,27),new Point(56,35),new Point(46,35)});
                        g.DrawLine(pen,49,28,49,35);
                        g.DrawPolygon(pen,new[]{new Point(73,27),new Point(75,27),new Point(79,24),new Point(79,35),new Point(75,32),new Point(73,32)});
                        g.DrawArc(pen,78,26,6,7,-48,96);g.DrawArc(pen,77,23,10,13,-50,100);
                        for(int k=0;k<3;k++)g.FillEllipse(tint,102+4*k,28.5f,2,2);
                        g.TextRenderingHint=TextRenderingHint.AntiAliasGridFit;
                        g.DrawString("11:44",font,tint,130,21.8f,StringFormat.GenericTypographic);
                        g.Restore(state);
                    }
                    using(var bmp=ReplyInk.Paint(Turn(44,27,13954917),558,2,dark))g.DrawImageUnscaled(bmp,342,y+39);
                }
                canvas.Save("build/tests/reply-preview.png",ImageFormat.Png);
            }
        }
        internal static async Task Accessibility(Form host){
            // Real UIA reports every control on an off-screen host as hidden.
            // Use a transparent fixture inside the work area for this check only.
            var saved=host.Bounds;
            host.Opacity=0;
            var screen=Screen.PrimaryScreen.WorkingArea;
            host.Bounds=new Rectangle(screen.X+10,screen.Y+10,600,430);
            var labels=new List<Control>();
            for(int i=0;i<4;i++)labels.Add(new Button{Text="action",Bounds=new Rectangle(20+28*i,144,23,24)});
            var time=new Label{Text="11:44",AutoSize=false,Bounds=new Rectangle(136,149,33,15)};
            labels.Add(time);
            try{
                host.Controls.AddRange(labels.ToArray());
                var hwnd=host.Handle;var rect=host.RectangleToScreen(host.ClientRectangle);
                var slot=new Slot(rect.Left+150,rect.Bottom-45,320,rect.Left+20,rect.Right-40);
                var actual=await Task.Run(()=>ReplyLayout.Find(hwnd,rect,slot,1,new[]{Turn(44,27,13954917)}));
                Check(actual.Count==1 && actual[0].usage.total==13954917,"native window time and actions");
                time.Top+=56;
                var moved=await Task.Run(()=>ReplyLayout.Follow(actual,rect,slot,1));
                Check(moved.Count==1&&moved[0].area.Top==actual[0].area.Top+56,"follow scroll");
                time.Text="11:45";
                var changed=await Task.Run(()=>ReplyLayout.Follow(moved,rect,slot,1));
                Check(changed.Count==0,"do not keep stale time");
                Console.WriteLine("OK native footer detection, moved timestamp, recycled time control");
            }finally{foreach(var c in labels)c.Dispose();host.Bounds=saved;host.Opacity=1;}
        }
        internal static async Task BrowserAccessibility(Form host){
            var saved=host.Bounds;host.Opacity=0;
            var screen=Screen.PrimaryScreen.WorkingArea;
            host.Bounds=new Rectangle(screen.X+10,screen.Y+10,640,500);
            try{
                using(var web=new WebView2{Dock=DockStyle.Fill}){
                    host.Controls.Add(web);
                    var env=await CoreWebView2Environment.CreateAsync(null,Path.Combine(Program.Local,"WebView2"));
                    await web.EnsureCoreWebView2Async(env);
                    var ready=new TaskCompletionSource<bool>();
                    web.CoreWebView2.NavigationCompleted+=(s,e)=>ready.TrySetResult(e.IsSuccess);
                    string actions="<button aria-label='复制'>▢</button><button aria-label='评价'>+</button><button aria-label='朗读'>◁</button><button aria-label='更多'>…</button>";
                    web.NavigateToString("<!doctype html><meta charset=utf-8><style>body{margin:0;padding:0 22px;height:1400px;font:11px 'Segoe UI'}section{display:flex;gap:4px;align-items:center}button{height:24px;width:24px;border:none;background:none}time{margin-left:6px}</style>"+
                        "<div style='height:125px'></div><section>"+actions+"<time>11:44</time></section><div style='height:70px'>11:44</div>"+
                        "<section>"+actions+"<time>11:45</time></section>");
                    await Task.WhenAny(ready.Task,Task.Delay(4500));Check(ready.Task.IsCompleted&&ready.Task.Result,"render host fixture");
                    var hwnd=host.Handle;var rect=host.RectangleToScreen(host.ClientRectangle);
                    var slot=new Slot(rect.Left+160,rect.Bottom-40,320,rect.Left+22,rect.Right-25);
                    var records=new[]{Turn(44,27,13954917),Turn(45,8,3451)};
                    List<ReplyLayout.Anchor> actual=null;
                    for(int i=0;i<8;i++){
                        actual=await Task.Run(()=>ReplyLayout.Find(hwnd,rect,slot,1,records));
                        if(actual.Count==2)break;
                        await Task.Delay(120);
                    }
                    Check(actual.Count==2,"browser time label after four actions, excluding body text");
                    await web.CoreWebView2.ExecuteScriptAsync("window.scrollTo(0,103)");
                    await Task.Delay(180);
                    var next=await Task.Run(()=>ReplyLayout.Find(hwnd,rect,slot,1,records));
                    Check(next.Count==1 && next[0].usage.total==3451,"browser scroll excludes clipped response");
                    Console.WriteLine("OK Chromium roles, 2 visible responses, unrelated clock ignored, scroll clipping");
                    host.Controls.Remove(web);
                }
            }finally{host.Bounds=saved;host.Opacity=1;}
        }
    }
}
