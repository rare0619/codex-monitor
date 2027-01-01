using System;
using System.Diagnostics;
using System.Drawing;
using System.Runtime.InteropServices;

namespace CodexMonitor {
    // Focus chooses a conversation window. Its visibility, not focus, determines
    // how long to display the readings. Do not change the host's style or owner.
    sealed class HostWindow {
        [StructLayout(LayoutKind.Sequential)]
        struct Rect{public int Left,Top,Right,Bottom;}
        [DllImport("user32.dll")]static extern bool IsWindowVisible(IntPtr h);
        [DllImport("user32.dll")]static extern bool IsIconic(IntPtr h);
        [DllImport("user32.dll")]static extern IntPtr GetWindow(IntPtr h,uint relation);
        [DllImport("user32.dll")]static extern uint GetWindowThreadProcessId(IntPtr h,out int pid);
        [DllImport("user32.dll")]static extern bool GetClientRect(IntPtr h,out Rect bounds);
        [DllImport("user32.dll")]static extern bool ClientToScreen(IntPtr h,ref Point location);
        [DllImport("dwmapi.dll")]static extern int DwmGetWindowAttribute(IntPtr h,int attribute,out int value,int bytes);
        readonly Func<int,bool> isClient;
        readonly Func<IntPtr> find;
        IntPtr current,checkedWindow;
        int pid,checkedPid;
        long retry;
        internal int Generation {get;private set;}
        internal HostWindow():this(IsClient,FindSingle){}
        internal HostWindow(Func<int,bool> accepts,Func<IntPtr> discover){
            isClient=accepts;find=discover;
        }
        static bool IsClient(int process){
            try{
                using(var app=Process.GetProcessById(process)){
                    string name=app.ProcessName;
                    return String.Equals(name,"ChatGPT",StringComparison.OrdinalIgnoreCase)
                        || String.Equals(name,"Codex",StringComparison.OrdinalIgnoreCase);
                }
            }catch(ArgumentException){}catch(InvalidOperationException){}catch(System.ComponentModel.Win32Exception){}
            return false;
        }
        static bool HasVisibleOwner(IntPtr h){
            var owner=GetWindow(h,4); // GW_OWNER, ignore invisible taskbar proxies.
            return owner!=IntPtr.Zero && IsWindowVisible(owner);
        }
        static IntPtr FindSingle(){
            // A collector may start while the user is in a different application.
            // Never guess among multiple independent desktop clients.
            IntPtr candidate=IntPtr.Zero;bool ambiguous=false;
            foreach(string name in new[]{"ChatGPT","Codex"}){
                foreach(var proc in Process.GetProcessesByName(name))using(proc){
                    try{
                        var h=proc.MainWindowHandle;
                        if(h==IntPtr.Zero || !Displayable(h) || HasVisibleOwner(h))continue;
                        if(candidate!=IntPtr.Zero && h!=candidate)ambiguous=true;
                        candidate=h;
                    }catch(InvalidOperationException){}catch(System.ComponentModel.Win32Exception){}
                }
            }
            return ambiguous?IntPtr.Zero:candidate;
        }
        internal static bool Displayable(IntPtr h){
            if(h==IntPtr.Zero || !IsWindowVisible(h) || IsIconic(h))return false;
            int cloaked;
            return DwmGetWindowAttribute(h,14,out cloaked,sizeof(int))!=0 || cloaked==0;
        }
        internal static bool Bounds(IntPtr h,out Rectangle area){
            area=Rectangle.Empty;
            Rect box;Point p=Point.Empty;
            if(!Displayable(h)||!GetClientRect(h,out box)||!ClientToScreen(h,ref p))return false;
            area=new Rectangle(p.X,p.Y,box.Right,box.Bottom);
            return true;
        }
        void Consider(IntPtr h,int id,float scale){
            Rectangle area;
            if(h==IntPtr.Zero || id<=0 || HasVisibleOwner(h) || !isClient(id)
              || !Bounds(h,out area) || area.Width<320*scale || area.Height<250*scale)return;
            if(current!=h || pid!=id)Generation++;
            current=h;pid=id;
        }
        internal IntPtr Select(IntPtr foreground,float scale,long now){
            int owner=0;
            if(current!=IntPtr.Zero && (GetWindowThreadProcessId(current,out owner)==0||owner!=pid)){
                current=IntPtr.Zero;pid=0;checkedWindow=IntPtr.Zero;retry=0;
            }
            int id=0;
            if(foreground!=IntPtr.Zero)GetWindowThreadProcessId(foreground,out id);
            if(foreground!=checkedWindow || id!=checkedPid){
                checkedWindow=foreground;checkedPid=id;
                if(foreground!=current)Consider(foreground,id,scale);
            }
            if(now>=retry){
                retry=now+4000;
                // A replaced Electron window can remain alive but hidden.
                // Preserve an intentionally minimized selection and never
                // guess between multiple visible clients in the background.
                if(current==IntPtr.Zero || (!IsIconic(current) && !Displayable(current))){
                    var single=find();
                    if(single!=IntPtr.Zero && GetWindowThreadProcessId(single,out id)!=0)Consider(single,id,scale);
                }
            }
            return current;
        }
    }
}
