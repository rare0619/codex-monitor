using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Windows.Forms;

namespace CodexMonitor {
    // No HWND, no hooks, no focus and no mouse capture. A click always belongs to
    // the real control underneath. Recognize a pair only inside the rate glyphs.
    sealed class RateTarget:IDisposable {
        [DllImport("user32.dll")]static extern short GetAsyncKeyState(int button);
        [DllImport("user32.dll")]static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")]static extern IntPtr WindowFromPoint(Point at);
        [DllImport("user32.dll")]static extern IntPtr GetAncestor(IntPtr handle,uint flag);
        readonly Timer timer=new Timer{Interval=16};
        readonly Action open;
        IntPtr host;
        Rectangle bounds;
        bool previousDown,first,entered,pressed;
        int firstTime,pressTime;
        Point start,firstPoint;
        internal bool Hover {get;private set;}
        internal RateTarget(Action action) {
            open=action;
            timer.Tick+=(s,e)=>Poll();
        }
        internal void Place(Point point,int width,float zoom,IntPtr window) {
            var box=InlineMeter.RateBounds(width,zoom);
            box.Offset(point);
            if(host==window && bounds==box)return;
            Reset();host=window;bounds=box;
            timer.Start();
        }
        internal void Hide(){
            timer.Stop();host=IntPtr.Zero;bounds=Rectangle.Empty;Reset();
        }
        void Reset(){first=pressed=previousDown=entered=Hover=false;}
        internal static bool IsOver(IntPtr window,Rectangle area,Point p){
            return area.Contains(p) && window!=IntPtr.Zero && GetAncestor(WindowFromPoint(p),2)==window;
        }
        void Poll(){
            var p=Cursor.Position;
            if(!IsOver(host,bounds,p)){Reset();return;}
            // A background window can still show details under the pointer.
            // Leave activation to the app and ignore any background clicks.
            if(GetForegroundWindow()!=host){Reset();Hover=true;return;}
            // Only the primary mouse button, only while hovering the speed label.
            bool down=GetAsyncKeyState(SystemInformation.MouseButtonsSwapped?2:1)<0;
            Sample(p,down,Environment.TickCount);
        }
        static bool Nearby(Point x,Point y){
            var size=SystemInformation.DoubleClickSize;
            return Math.Abs(x.X-y.X)<=size.Width/2 && Math.Abs(x.Y-y.Y)<=size.Height/2;
        }
        internal void Sample(Point p,bool down,int tick) {
            if(!bounds.Contains(p)){Reset();return;}
            Hover=true;
            if(!entered){entered=true;previousDown=down;return;}
            if(previousDown==down)return;
            previousDown=down;
            if(down){
                if(first && (unchecked((uint)(tick-firstTime))>SystemInformation.DoubleClickTime||!Nearby(firstPoint,p)))first=false;
                start=p;pressTime=tick;pressed=true;
                return;
            }
            if(!pressed||!Nearby(start,p)||unchecked((uint)(tick-pressTime))>SystemInformation.DoubleClickTime){
                pressed=first=false;return;
            }
            pressed=false;
            if(first){first=false;open();return;}
            first=true;firstPoint=start;firstTime=pressTime;
        }
        public void Dispose(){timer.Dispose();}
    }
}
