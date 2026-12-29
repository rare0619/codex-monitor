using System;
using System.Collections.Generic;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

namespace CodexMonitor {
    static class SessionTest {
        [StructLayout(LayoutKind.Sequential)]
        struct Rect {internal int left,top,right,bottom;}
        [DllImport("user32.dll")]static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")]static extern IntPtr WindowFromPoint(Point p);
        [DllImport("user32.dll")]static extern bool IsWindowVisible(IntPtr h);
        [DllImport("user32.dll")]static extern bool GetWindowRect(IntPtr h,out Rect r);
        [DllImport("user32.dll")]static extern int GetWindowLongW(IntPtr h,int index);
        [DllImport("user32.dll")]static extern IntPtr SendMessageW(IntPtr h,int msg,IntPtr w,IntPtr l);
        static void Check(bool ok,string label){
            if(!ok)throw new Exception("session bubbles: "+label);
            Console.WriteLine("PASS session bubbles "+label);
        }
        static Point Center(Rectangle r){return new Point(r.Left+r.Width/2,r.Top+r.Height/2);}
        static bool Hit(SessionBubbles b,Point local,bool expected){
            local.Offset(b.Layout.area.Location);
            for(int i=0;i<30;i++){
                if((WindowFromPoint(local)==b.Handle)==expected)return true;
                Thread.Sleep(10);
            }
            return false;
        }
        static void Button(SessionBubbles b,Point pt,bool down){
            // Address only this test's own HWND. Do not move the pointer, send
            // global input, activate a host, or open a real conversation.
            var xy=new IntPtr((pt.Y<<16)|(pt.X&0xffff));
            SendMessageW(b.Handle,down?0x201:0x202,down?(IntPtr)1:IntPtr.Zero,xy);
        }
        static bool simulate;
        static void Click(SessionBubbles b,Rectangle r){
            Point p=Center(r);
            if(!simulate&&!Hit(b,p,true))throw new Exception("session bubble is not a native hit target at "+p);
            Button(b,p,true);Button(b,p,false);
        }
        static bool Placed(SessionBubbles b,Rectangle screen){
            Rect r;
            return IsWindowVisible(b.Handle) && GetWindowRect(b.Handle,out r) &&
                Rectangle.FromLTRB(r.left,r.top,r.right,r.bottom)==b.Layout.area &&
                screen.Contains(b.Layout.area);
        }
        static void CheckEdges(int count){
            // Exercise negative desktop origins even on single-monitor machines.
            int cases=0;
            foreach(var screen in new[]{new Rectangle(-1920,0,1920,1080),new Rectangle(0,-900,1440,900)})
            foreach(float dpi in new[]{1f,1.25f,1.75f,2f})
            foreach(int size in new[]{138,186,250}){
                int d=(int)Math.Round(size*dpi);
                foreach(int x in new[]{screen.Left,screen.Right-d})
                foreach(int y in new[]{screen.Top,screen.Bottom-d}){
                    var pet=new Rectangle(x,y,d,d);
                    var q=BubbleLayout.Place(pet,screen,dpi,1);
                    int total=0;
                    for(int page=0;page<count;page++){
                        var a=SessionLayout.Place(pet,screen,dpi,count,page);
                        if(!screen.Contains(a.area)||a.area.IntersectsWith(pet)||a.area.IntersectsWith(q.area)||
                            a.first!=total||a.page!=page||a.rows.Length==0)throw new Exception("session edge layout");
                        total+=a.rows.Length;
                        if(page+1==a.pages)break;
                    }
                    if(total!=count)throw new Exception("session pagination lost notices");
                    cases++;
                }
            }
            Check(cases==96,"all notices fit at four corners on negative-origin desktops, 3 sizes, 4 DPI scales");
        }
        internal static void Run(Widget w,bool simulated){
            simulate=simulated;
            var states=new[]{"running","completed","failed","interrupted"};
            var items=new SessionNotice[12];
            for(int i=0;i<items.Length;i++)items[i]=new SessionNotice{
                thread="fixture-"+i,turn="turn-"+i,title="测试会话 "+(i+1),state=states[i%4],host="local",start=i+1};
            CheckEdges(items.Length);
            var clicked=new List<SessionNotice>();
            var original=w.Location;
            float scale;
            using(var g=w.CreateGraphics())scale=g.DpiX/96f;
            var active=GetForegroundWindow();
            using(var b=new SessionBubbles(clicked.Add))try{
                Action update=()=>b.Update(w,items,scale,false,true,true);
                update();
                Check(Placed(b,Screen.FromRectangle(w.Bounds).WorkingArea),"native bounds match layout");
                int ex=GetWindowLongW(b.Handle,-20);
                Check((ex&0x080c00a8)==0x08080088,"layered pinned no-activate tool window without taskbar or click-through style");
                Check(SendMessageW(b.Handle,0x21,w.Handle,(IntPtr)0x02010001)==(IntPtr)3,"mouse activation refused");
                Check(b.Layout.pages>1 && b.Layout.rows.Length>=2,"multiple visible rows and pages");
                var first=b.Layout.rows[0];
                var gap=new Point(Center(first).X,(first.Bottom+b.Layout.rows[1].Top+1)/2);
                if(!simulate)Check(Hit(b,Center(first),true) && Hit(b,gap,false),"opaque row accepts hit, transparent gap passes through");
                else using(var image=SessionBubbles.Paint(b.Layout,items,false,1))
                    Check(image.GetPixel(Center(first).X,Center(first).Y).A>220 && image.GetPixel(gap.X,gap.Y).A==0,"opaque row and transparent gap in rendered layer");
                Button(b,gap,true);Button(b,gap,false);
                Check(clicked.Count==0,"gap cannot trigger navigation");
                int pages=b.Layout.pages;
                for(int page=0;page<pages;page++){
                    var layout=b.Layout;
                    Check(layout.page==page && layout.first==clicked.Count,"page "+(page+1)+" contiguous");
                    foreach(var row in layout.rows){
                        int n=clicked.Count;
                        Click(b,row);
                        if(clicked.Count!=n+1 || clicked[n]!=items[n])throw new Exception("wrong session callback "+n);
                    }
                    Click(b,layout.next);update();
                }
                Check(clicked.Count==items.Length && b.Layout.page==0,"each notice opens once, including running and terminal states");
                Click(b,b.Layout.previous);update();
                Check(b.Layout.page==pages-1 && clicked.Count==items.Length,"previous page wraps without navigation");
                b.Hide();
                Check(!IsWindowVisible(b.Handle),"hide removes native window");
                var single=new[]{items[0]};
                b.Update(w,single,scale,true,true,false);
                Check(Placed(b,Screen.FromRectangle(w.Bounds).WorkingArea) && b.Layout.rows.Length==1 &&
                    b.Layout.page==0 && b.Layout.pages==1,"show redraws one dark row without old pager");
                Point p=Center(b.Layout.rows[0]);
                Button(b,p,true);
                single[0]=items[1];
                b.Update(w,single,scale,true,true,false);
                Button(b,p,false);
                Check(clicked.Count==items.Length,"replaced row cannot redirect an in-flight click");
                Click(b,b.Layout.rows[0]);
                Check(clicked.Count==items.Length+1 && clicked[items.Length]==items[1],"redrawn row routes current notice");
                foreach(var display in Screen.AllScreens){
                    var work=display.WorkingArea;
                    if(work.Width<w.Width || work.Height<w.Height)continue;
                    foreach(var location in new[]{work.Location,new Point(work.Right-w.Width,work.Bottom-w.Height)}){
                        w.Location=location;
                        b.Update(w,single,scale,false,true,false);
                        Check(Placed(b,work) && !w.Bounds.IntersectsWith(b.Layout.area),"tracks owner at working-area edge");
                    }
                }
                b.Update(w,new SessionNotice[0],scale,false,true,false);
                Check(!IsWindowVisible(b.Handle),"empty list hides all rows");
                Check(GetForegroundWindow()==active && active!=b.Handle,"clicks, pagination and redraw preserve foreground");
            }finally{w.Location=original;}
        }
    }
}
