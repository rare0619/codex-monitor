using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Windows.Automation;
using System.Windows.Forms;

namespace CodexMonitor {
    // Only a direct user action can bring the selected client to the front.
    sealed class SidePanel:IWin32Window {
        [DllImport("user32.dll")]static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")]static extern bool SetForegroundWindow(IntPtr hwnd);
        [DllImport("user32.dll")]static extern bool ShowWindowAsync(IntPtr hwnd,int command);
        [DllImport("user32.dll")]static extern uint GetWindowThreadProcessId(IntPtr hwnd,out int pid);
        [DllImport("user32.dll")]static extern bool GetClientRect(IntPtr hwnd,out Rectangle rc);
        [DllImport("user32.dll")]static extern bool ClientToScreen(IntPtr hwnd,ref Point point);
        [DllImport("user32.dll")]static extern bool IsWindowVisible(IntPtr hwnd);
        [DllImport("user32.dll")]static extern bool IsIconic(IntPtr hwnd);
        readonly float scale;
        public IntPtr Handle{get;private set;}
        readonly int ownerPid;
        internal SidePanel(IntPtr hwnd,float dpi) {
            Handle=hwnd;scale=dpi;
            GetWindowThreadProcessId(hwnd,out ownerPid);
        }
        internal bool Current {get{return GetForegroundWindow()==Handle && Attached;}}
        internal bool Alive {get{
            int id;
            return ownerPid!=0 && GetWindowThreadProcessId(Handle,out id)!=0 && id==ownerPid;
        }}
        internal bool Attached {get{return Alive && HostWindow.Displayable(Handle);}}
        internal async System.Threading.Tasks.Task<bool> PrepareForClick(){
            if(!Alive || !IsWindowVisible(Handle))return false;
            var previous=GetForegroundWindow();
            if(IsIconic(Handle)){
                ShowWindowAsync(Handle,9); // SW_RESTORE
                for(int i=0;i<20 && Alive && IsIconic(Handle);i++)
                    await System.Threading.Tasks.Task.Delay(25);
            }
            if(Current)return true;
            if(!Attached)return false;
            // Windows may deny foreground activation. An owned, non-activating
            // dock can still follow the validated client in the background.
            if(GetForegroundWindow()==previous)SetForegroundWindow(Handle);
            return Attached;
        }
        Rectangle Client(){
            Rectangle rect;Point start=Point.Empty;
            if(!GetClientRect(Handle,out rect)||!ClientToScreen(Handle,ref start))return Rectangle.Empty;
            return new Rectangle(start,rect.Size);
        }
        internal static Rectangle Placement(Rectangle host,float dpi) {
            if(host.Width<260*dpi||host.Height<200*dpi)return Rectangle.Empty;
            int inset=(int)Math.Round(7*dpi),title=(int)Math.Round(44*dpi);
            int wide=(int)Math.Round(Math.Min(850*dpi,Math.Max(448*dpi,host.Width*.44)));
            int width=Math.Min(host.Width-2*inset,wide);
            return new Rectangle(host.Right-inset-width,host.Top+title,width,host.Height-inset-title);
        }
        internal Rectangle Bounds{get{return Placement(Client(),scale);}}
        internal static bool InHeader(Rectangle host,Rectangle tab,float dpi) {
            return host.Contains(tab)&&tab.Top<=host.Top+102*dpi && tab.Height<=60*dpi
                && tab.Height>=12*dpi && tab.Width>=30*dpi && tab.Right>host.Left+host.Width*.38;
        }
        internal bool SelectExistingTab(Func<bool> valid) {
            const string title="Codex 用量监视器";
            try {
                if(!valid()||!Current)return false;
                var root=AutomationElement.FromHandle(Handle);
                if(root==null)return false;
                var match=new AndCondition(new PropertyCondition(AutomationElement.NameProperty,title),
                    new OrCondition(
                        new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.TabItem),
                        new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.Button),
                        new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.Document)));
                foreach(AutomationElement item in root.FindAll(TreeScope.Descendants,match)){
                    if(!valid()||!Current)return false;
                    if(item.Current.IsOffscreen||!item.Current.IsEnabled)continue;
                    var r=item.Current.BoundingRectangle;
                    if(r.IsEmpty)continue;
                    var box=new Rectangle((int)r.X,(int)r.Y,(int)r.Width,(int)r.Height);
                    var area=Client();
                    if(item.Current.ControlType==ControlType.Document){
                        if(box.Width>=240*scale && box.Height>=140*scale && area.IntersectsWith(box))return true;
                        continue;
                    }
                    if(!InHeader(area,box,scale))continue;
                    object pattern;
                    if(item.TryGetCurrentPattern(SelectionItemPattern.Pattern,out pattern)){
                        var selection=(SelectionItemPattern)pattern;
                        if(!valid()||!Current)return false;
                        if(!selection.Current.IsSelected)selection.Select();
                        return true;
                    }
                    if(item.TryGetCurrentPattern(InvokePattern.Pattern,out pattern) && valid() && Current){
                        ((InvokePattern)pattern).Invoke();
                        return true;
                    }
                }
            }catch(ElementNotAvailableException){}catch(InvalidOperationException){}
            catch(COMException){}catch(UnauthorizedAccessException){}catch(ArgumentException){}
            return false;
        }
    }
}
