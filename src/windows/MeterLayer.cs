using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace CodexMonitor {
    // A nonactivating, click-through bitmap with no Form or child controls.
    // Only the composer can opt into drag input, via the explicit tray action.
    class MeterLayer:NativeWindow,IDisposable {
        [DllImport("user32.dll")]static extern bool SetWindowPos(IntPtr hwnd,IntPtr after,int x,int y,int cx,int cy,uint flags);
        [DllImport("user32.dll")]static extern IntPtr GetWindow(IntPtr hwnd,uint relation);
        [DllImport("user32.dll",EntryPoint="GetWindowLongW")]static extern int GetStyle(IntPtr hwnd,int index);
        const uint Previous=3;
        const int ExStyle=-20,Topmost=8;
        IntPtr window;
        const uint NoSize=1,NoMove=2,NoOrder=4,NoActivate=16,ShowLayer=64,HideLayer=128,NoOwnerOrder=512;
        const uint Passive=NoActivate|NoOwnerOrder|NoSize;
        protected virtual bool AcceptDrag{get{return false;}}
        protected Point location;
        protected bool visible;
        internal void EnsureLayer(){
            if(Handle!=IntPtr.Zero)return;
            CreateHandle(new CreateParams{
                Caption="Codex · 本轮用量",X=0,Y=0,Width=1,Height=1,
                Style=unchecked((int)0x80000000)|(AcceptDrag?0:0x08000000),
                ExStyle=0x08080080|(AcceptDrag?0:0x20)
            });
        }
        internal void FollowWindow(IntPtr h){
            if(window==h)return;
            Conceal();window=h;
        }
        // Place all of our layers together immediately above the host, below
        // any overlapping app. Windows clips them naturally as other apps move.
        // Only change our own HWND, never activate or reparent the desktop app.
        bool PlaceInStack(bool show){
            uint flags=Passive|NoMove|(show?ShowLayer:0u);
            if(window==IntPtr.Zero)return SetWindowPos(Handle,IntPtr.Zero,0,0,0,0,flags);
            if(!HostWindow.Displayable(window))return false;
            bool pinned=(GetStyle(window,ExStyle)&Topmost)!=0;
            if(!pinned && (GetStyle(Handle,ExStyle)&Topmost)!=0 &&
                !SetWindowPos(Handle,new IntPtr(-2),0,0,0,0,Passive|NoMove))return false;
            IntPtr above=GetWindow(window,Previous);
            for(int i=0;above!=IntPtr.Zero&&i<64;i++){
                if(above==Handle){
                    if(!show)return true;
                    return SetWindowPos(Handle,IntPtr.Zero,0,0,0,0,flags|NoOrder);
                }
                var neighbour=NativeWindow.FromHandle(above) as MeterLayer;
                if(neighbour==null || neighbour.window!=window)break;
                above=GetWindow(above,Previous);
            }
            if(!pinned && above!=IntPtr.Zero && (GetStyle(above,ExStyle)&Topmost)!=0)
                above=IntPtr.Zero; // HWND_TOP is limited to the ordinary group.
            if(pinned && above==IntPtr.Zero)above=new IntPtr(-1);
            return SetWindowPos(Handle,above,0,0,0,0,flags);
        }
        internal bool Present(Bitmap bitmap,Point pos){
            EnsureLayer();
            if(!InlineMeter.Present(Handle,bitmap,pos))return false;
            location=pos;
            if(!PlaceInStack(!visible)){Conceal();return false;}
            visible=true;
            return true;
        }
        internal void Move(Point pos){
            if(visible && !PlaceInStack(false)){Conceal();return;}
            if(pos!=location && SetWindowPos(Handle,IntPtr.Zero,pos.X,pos.Y,0,0,Passive|NoOrder))location=pos;
        }
        internal void Conceal(){
            if(visible && Handle!=IntPtr.Zero)SetWindowPos(Handle,IntPtr.Zero,0,0,0,0,Passive|NoMove|NoOrder|HideLayer);
            visible=false;
        }
        protected override void WndProc(ref Message m){
            if(!AcceptDrag && m.Msg==0x84){m.Result=(IntPtr)(-1);return;} // HTTRANSPARENT
            if(m.Msg==0x21){m.Result=(IntPtr)3;return;} // MA_NOACTIVATE
            base.WndProc(ref m);
        }
        public virtual void Dispose(){if(Handle!=IntPtr.Zero)DestroyHandle();}
    }
}
