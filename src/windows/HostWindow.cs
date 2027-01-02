using System;
using System.Collections.Generic;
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
        delegate bool EnumWindow(IntPtr h,IntPtr state);
        [DllImport("user32.dll")]static extern bool EnumWindows(EnumWindow visit,IntPtr state);
        [DllImport("user32.dll")]static extern IntPtr GetWindow(IntPtr h,uint relation);
        [DllImport("user32.dll")]static extern uint GetWindowThreadProcessId(IntPtr h,out int pid);
        [DllImport("user32.dll")]static extern bool GetClientRect(IntPtr h,out Rect bounds);
        [DllImport("user32.dll")]static extern bool ClientToScreen(IntPtr h,ref Point location);
        [DllImport("dwmapi.dll")]static extern int DwmGetWindowAttribute(IntPtr h,int attribute,out int value,int bytes);
        readonly Func<int,bool> isClient;
        readonly Func<IntPtr> find,findForClick;
        IntPtr current,checkedWindow;
        int pid,checkedPid;
        long retry;
        internal int Generation {get;private set;}
        internal HostWindow():this(IsClient,()=>FindSingle(false)){findForClick=()=>FindSingle(true);}
        internal HostWindow(Func<int,bool> accepts,Func<IntPtr> discover){
            isClient=accepts;find=findForClick=discover;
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
        static IntPtr FindSingle(bool includeMinimized){
            // Multiple desktop windows may belong to a single Electron process.
            var clients=new HashSet<int>();
            foreach(string name in new[]{"ChatGPT","Codex"})
                foreach(var proc in Process.GetProcessesByName(name))using(proc)clients.Add(proc.Id);
            if(clients.Count==0)return IntPtr.Zero;
            IntPtr candidate=IntPtr.Zero;bool ambiguous=false;
            EnumWindows((h,state)=>{
                int id;
                GetWindowThreadProcessId(h,out id);
                if(!clients.Contains(id)||!IsWindowVisible(h)||HasVisibleOwner(h)||Cloaked(h))return true;
                Rect rc;
                if(IsIconic(h)){if(!includeMinimized)return true;}
                else if(!GetClientRect(h,out rc)||rc.Right<320||rc.Bottom<250)return true;
                if(candidate!=IntPtr.Zero){ambiguous=true;return false;}
                candidate=h;
                return true;
            },IntPtr.Zero);
            return ambiguous?IntPtr.Zero:candidate;
        }
        static bool Cloaked(IntPtr h){
            int cloaked;
            return DwmGetWindowAttribute(h,14,out cloaked,sizeof(int))==0 && cloaked!=0;
        }
        internal static bool Displayable(IntPtr h){
            return h!=IntPtr.Zero && IsWindowVisible(h) && !IsIconic(h) && !Cloaked(h);
        }
        internal IntPtr PanelTarget(IntPtr foreground,float scale,long now){
            // The tray and the pet can receive a click while Codex is in the
            // background. Prefer the same client that owns the inline meter.
            var h=Select(foreground,scale,now);
            if(h==IntPtr.Zero || !IsWindowVisible(h) || Cloaked(h))h=findForClick();
            int id;
            if(h==IntPtr.Zero || GetWindowThreadProcessId(h,out id)==0 || !isClient(id)
                || (h==current && id!=pid) || HasVisibleOwner(h))return IntPtr.Zero;
            return h;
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
