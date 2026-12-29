using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Windows.Automation;
using System.Windows.Forms;

namespace CodexMonitor {
    // This code runs only for a user's double click. Do not press any keys,
    // access the clipboard, look at the conversation or modify the host.
    sealed class SidePanel:IWin32Window {
        [DllImport("user32.dll")]static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")]static extern bool GetClientRect(IntPtr hwnd,out Rectangle rc);
        [DllImport("user32.dll")]static extern bool ClientToScreen(IntPtr hwnd,ref Point point);
        [DllImport("user32.dll")]static extern bool IsWindow(IntPtr hwnd);
        [DllImport("user32.dll")]static extern bool IsWindowVisible(IntPtr hwnd);
        [DllImport("user32.dll")]static extern bool IsIconic(IntPtr hwnd);
        readonly float scale;
        public IntPtr Handle{get;private set;}
        internal SidePanel(IntPtr hwnd,float dpi) {Handle=hwnd;scale=dpi;}
        internal bool Current {get{return GetForegroundWindow()==Handle && !IsIconic(Handle);}}
        internal bool Alive {get{return IsWindow(Handle);}}
        internal bool Attached {get{return IsWindowVisible(Handle) && !IsIconic(Handle);}}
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
