using System;
using System.Diagnostics;
using System.Drawing;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace CodexMonitor {
    // Two windows in this test executable only. No input events or focus changes
    // are sent to any user application.
    static class BackgroundTest {
        [DllImport("user32.dll")]static extern IntPtr GetWindow(IntPtr h,int relation);
        [DllImport("user32.dll")]static extern int GetWindowLong(IntPtr h,int field);
        [DllImport("user32.dll")]static extern bool IsWindowVisible(IntPtr h);
        [DllImport("user32.dll")]static extern IntPtr GetFocus();
        [DllImport("user32.dll")]static extern IntPtr WindowFromPoint(Point p);
        static void Check(bool ok,string reason){if(!ok)throw new Exception(reason);}
        static bool Above(IntPtr high,IntPtr low){
            for(int n=0;n<128 && low!=IntPtr.Zero;n++){
                low=GetWindow(low,3);
                if(low==high)return true;
            }
            return false;
        }
        const BindingFlags Private=BindingFlags.Instance|BindingFlags.NonPublic;
        static void Seed(SpeedBar speed,Rectangle rc,Slot slot,IntPtr host){
            Action<string,object> set=(name,value)=>typeof(SpeedBar).GetField(name,Private).SetValue(speed,value);
            set("host",host);set("view",1);set("viewport",rc);set("slot",slot);
            set("retry",long.MaxValue);set("validUntil",long.MaxValue);
            speed.FollowWindow(host);
        }
        internal static void CheckStack(Form host){
            int pid=Process.GetCurrentProcess().Id;
            bool allow=true;
            var watcher=new HostWindow(id=>allow && id==pid,()=>IntPtr.Zero);
            IntPtr h=host.Handle;
            Check(HostWindow.Displayable(h),"host is displayable");
            Check(watcher.Select(h,1f,100)==h,"selected active client");
            var cold=new HostWindow(id=>id==pid,()=>h);
            Check(cold.Select(IntPtr.Zero,1f,100)==h,"can select sole background client on startup");
            var reading=new Reading{view=1,turnRate=63,turnInput=200,turnOutput=30};
            using(var other=new Form{StartPosition=FormStartPosition.Manual,FormBorderStyle=FormBorderStyle.None,ShowInTaskbar=false,
                Bounds=new Rectangle(host.Left+420,host.Top+80,540,600)})
            using(var field=new TextBox{Bounds=new Rectangle(20,20,320,44)})
            using(var speed=new SpeedBar(()=>reading,1f,hwnd=>{throw new Exception("unexpected action");},watcher))
            using(var footer=new MeterLayer())
            using(var image=ReplyInk.Paint(new ReplyUsage{total=230,hit=90,usd=0.12},340,1,false)){
                ((Timer)typeof(SpeedBar).GetField("follow",Private).GetValue(speed)).Stop();
                speed.ActiveBar=true;speed.ActiveFooters=false;speed.AutoPalette=2;
                var clip=host.RectangleToScreen(host.ClientRectangle);
                var slot=new Slot(clip.X+320,clip.Bottom-65,400,clip.X+70,clip.Right-70,clip.Bottom-95);
                var pos=new Point(clip.X+310,clip.Y+220);
                Seed(speed,clip,slot,h);
                Action update=()=>typeof(SpeedBar).GetMethod("UpdateBar",Private).Invoke(speed,null);
                update();footer.FollowWindow(h);Check(footer.Present(image,pos),"footer visible");
                Check(IsWindowVisible(speed.Handle)&&Above(speed.Handle,h)&&Above(footer.Handle,h),"both layers above host");
                Check((GetWindowLong(speed.Handle,-20)&8)==0 && (GetWindowLong(footer.Handle,-20)&8)==0,"no global topmost bit");
                allow=false;
                other.Controls.Add(field);other.Show();field.Focus();
                Check(GetFocus()==field.Handle,"second window owns input");
                Check(watcher.Select(other.Handle,1f,300)==h && watcher.Select(IntPtr.Zero,1f,400)==h,"retain client through focus loss");
                update();footer.Move(pos);
                Check(IsWindowVisible(speed.Handle)&&IsWindowVisible(footer.Handle),"still visible in background");
                Check(Above(other.Handle,speed.Handle)&&Above(other.Handle,footer.Handle),"another window covers both layers");
                Check(Above(speed.Handle,h)&&Above(footer.Handle,h),"still above client while covered");
                Check(WindowFromPoint(new Point(pos.X+20,pos.Y+10))==h,"uncovered part passes through");
                Check(WindowFromPoint(new Point(pos.X+150,pos.Y+10))==other.Handle,"covered part belongs to other app");
                Check(GetFocus()==field.Handle,"updates do not steal focus");
                other.Left=host.Right+10;update();footer.Move(pos);
                Check(IsWindowVisible(speed.Handle)&&IsWindowVisible(footer.Handle),"side by side, both present");
                Check(WindowFromPoint(new Point(pos.X+150,pos.Y+10))==h,"revealed part passes through");
                Check(GetFocus()==field.Handle,"moving cover leaves keyboard focus alone");
                host.TopMost=true;update();footer.Move(pos);
                Check(Above(speed.Handle,h)&&Above(footer.Handle,h),"can follow a pinned host");
                host.TopMost=false;update();footer.Move(pos);
                Check((GetWindowLong(speed.Handle,-20)&8)==0 && (GetWindowLong(footer.Handle,-20)&8)==0,"unpin both layers with client");
                var restart=new HostWindow(id=>id==pid,()=>other.Handle);
                Check(restart.Select(h,1f,100)==h,"select original client");
                host.Hide();update();footer.Move(pos);
                Check(!IsWindowVisible(speed.Handle)&&!IsWindowVisible(footer.Handle),"hide removes layers");
                using(var replacement=new SpeedBar(()=>null,1f,hwnd=>{},restart)){
                    ((Timer)typeof(SpeedBar).GetField("follow",Private).GetValue(replacement)).Stop();
                    Seed(replacement,clip,slot,h);
                    var probe=typeof(SpeedBar).GetField("request",Private);
                    var blocked=new System.Threading.Tasks.TaskCompletionSource<Slot?>();
                    probe.SetValue(replacement,blocked.Task);
                    Check(restart.Select(IntPtr.Zero,1f,4200)==other.Handle,"hidden old host yields to unique visible replacement");
                    typeof(SpeedBar).GetMethod("UpdateBar",Private).Invoke(replacement,null);
                    Check(probe.GetValue(replacement)==null,"replacement detaches blocked old UIA probe");
                    blocked.SetResult(slot);
                    Check(typeof(SpeedBar).GetField("slot",Private).GetValue(replacement)==null,"late result cannot restore old slot");
                }
                host.Show();other.BringToFront();field.Focus();
                Seed(speed,clip,slot,h);update();footer.Present(image,pos);
                Check(IsWindowVisible(speed.Handle)&&IsWindowVisible(footer.Handle),"show restores readings");
                Check(Above(other.Handle,speed.Handle)&&Above(other.Handle,footer.Handle),"restoring in background does not cover another active window");
                var minimized=new HostWindow(id=>id==pid,()=>other.Handle);
                Check(minimized.Select(h,1f,100)==h,"selected before minimize");
                host.WindowState=FormWindowState.Minimized;update();footer.Move(pos);
                Check(minimized.Select(IntPtr.Zero,1f,4200)==h,"minimize does not retarget another window");
                Check(!IsWindowVisible(speed.Handle)&&!IsWindowVisible(footer.Handle),"minimize removes layers");
                host.WindowState=FormWindowState.Normal;
                Seed(speed,clip,slot,h);update();Check(IsWindowVisible(speed.Handle),"restore visible");
                reading=null;update();Check(!IsWindowVisible(speed.Handle),"no current conversation stays hidden");
            }
            Console.WriteLine("OK Windows overlay stacking, split view, partial cover, focus change, startup, minimize, restore and non-chat pages");
        }
    }
}
