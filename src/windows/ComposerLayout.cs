using System;
using System.Collections.Generic;
using System.Drawing;
using System.Linq;
using System.Windows.Automation;

namespace CodexMonitor {
    // Query control roles and geometry. For clients lacking an Edit role, test
    // a fixed allowlist of composer actions. Never retrieve any text or values.
    internal struct Slot {
        internal int X, MidY, Width, Left, Right, EditBottom;
        internal int Center{get{return (Left+Right)/2;}}
        internal Slot(int x,int y,int width,int left,int right,int editBottom=Int32.MinValue) { X=x;MidY=y;Width=width;Left=left;Right=right;EditBottom=editBottom; }
        internal Point Place(Rectangle host,Size size,Point? preferred,float dpi) {
            int gap=Width-size.Width;
            int x=gap<0?Center-size.Width/2:X;
            int y=gap<0?host.Bottom-size.Height-2:MidY-size.Height/2;
            if(preferred.HasValue && gap>=0){
                var p=preferred.Value;
                x=Math.Max(X,Math.Min(p.X,X+gap));
                int pad=(int)Math.Round(3*dpi);
                y=Math.Max(y-pad,Math.Min(p.Y,y+pad));
            }
            // Do not draw on the typing surface even with a stale manual offset.
            y=Math.Max(EditBottom+1,y);
            return new Point(Math.Max(host.Left+4,Math.Min(host.Right-size.Width-4,x)),
                Math.Min(host.Bottom-size.Height-1,y));
        }
        internal int ClampLeft(int saved,int width) {return Math.Max(Left,Math.Min(saved,Right-width));}
    }

    static class ComposerLayout {
        static int Mid(Rectangle r){return r.Top+r.Height/2;}
        internal static Slot? Choose(Rectangle window, IEnumerable<Rectangle> edits,
                                    IEnumerable<Rectangle> actions, float dpi, IEnumerable<Rectangle> composerKeys=null) {
            var keys=actions.Where(b=>window.Contains(new Point(b.Left+b.Width/2,Mid(b)))
                && b.Width>=9*dpi && b.Width<=265*dpi && b.Height>=10*dpi && b.Height<=50*dpi
                && Mid(b)>window.Bottom-230*dpi && Mid(b)<window.Bottom-8*dpi).ToList();
            var inputs=edits.Where(r=>r.Width>=180*dpi && r.Height>=8*dpi
                && r.Bottom>window.Bottom-248*dpi && r.Bottom<=window.Bottom
                && r.Left>=window.Left && r.Right<=window.Right).OrderByDescending(r=>r.Width).ToList();
            var confirmed=new HashSet<Rectangle>(composerKeys??new Rectangle[0]);
            if(inputs.Count==0&&confirmed.Count==0)return null;
            Slot? best=null;
            double score=double.MinValue;
            foreach(var input in inputs.Concat(new[]{Rectangle.Empty})) {
                bool anchored=!input.IsEmpty;
                if(!anchored && inputs.Count>0)continue;
                foreach(var btn in keys) {
                    int y=Mid(btn);
                    if(anchored && (y<input.Bottom-9*dpi||y>input.Bottom+72*dpi)) continue;
                    if(!anchored && (y<window.Bottom-115*dpi || y>window.Bottom-21*dpi))continue;
                    int leftEdge=anchored?input.Left-(int)(26*dpi):window.Left;
                    int rightEdge=anchored?input.Right+(int)(26*dpi):window.Right;
                    var row=keys.Where(b=>Math.Abs(Mid(b)-y)<=6*dpi &&
                        b.Left>=leftEdge && b.Right<=rightEdge).OrderBy(b=>b.Left).ToList();
                    if(row.Count<3||(!anchored && !row.Any(b=>confirmed.Contains(b))))continue;
                    int start=row[0].Left,end=row.Max(b=>b.Right);
                    if(end-start<206*dpi || (!anchored && end-start>1110*dpi))continue;
                    if(anchored && (start>input.Left+90*dpi||end<input.Right-100*dpi))continue;
                    // Find the toolbar's open stretch between the model picker and the right controls.
                    int edge=row[0].Right; int gapLeft=0,gap=-1;
                    for(int i=1;i<row.Count;i++){
                        int d=row[i].Left-edge;
                        if(d>gap){gap=d; gapLeft=edge;}
                        edge=Math.Max(edge,row[i].Right);
                    }
                    if(gap<0)continue;
                    int center=(int)Math.Round(row.Average(b=>Mid(b)));
                    double weight=(anchored?200:0)+Math.Min(8,row.Count)*4+
                        Math.Min(500,gap/dpi)*.028-Math.Abs(anchored?(center-input.Bottom)/dpi-26:(window.Bottom-center)/dpi-48)*.9;
                    if(weight<=score)continue;
                    int pad=(int)Math.Round((gap>=140*dpi?14:7)*dpi);
                    int x=gapLeft+pad;
                    // Keep the readout near the left cluster if only a + button is exposed there.
                    if(gapLeft-start<52*dpi && gap>355*dpi)x=start+(int)(155*dpi);
                    best=new Slot(x,center,Math.Max(0,gapLeft+gap-pad-x),start,end,anchored?input.Bottom:Int32.MinValue);
                    score=weight;
                }
            }
            return best;
        }

        internal static Slot? Probe(IntPtr hwnd,Rectangle window,float scale) {
            // Read a single batch on the worker thread; do not subscribe to focus or keyboard events.
            var root=AutomationElement.FromHandle(hwnd);
            if(root==null)return null;
            var types=new[]{ControlType.Edit,ControlType.Button,ControlType.ComboBox,ControlType.SplitButton,ControlType.ProgressBar,ControlType.CheckBox};
            var condition=new OrCondition(types.Select(t=>(Condition)new PropertyCondition(AutomationElement.ControlTypeProperty,t)).ToArray());
            var request=new CacheRequest{AutomationElementMode=AutomationElementMode.None,TreeScope=TreeScope.Element};
            request.Add(AutomationElement.BoundingRectangleProperty);
            request.Add(AutomationElement.ControlTypeProperty);
            request.Add(AutomationElement.IsOffscreenProperty);
            request.Add(AutomationElement.IsEnabledProperty);
            var inputs=new List<Rectangle>();var actions=new List<Rectangle>();
            using(request.Activate()){
                foreach(AutomationElement el in root.FindAll(TreeScope.Descendants,condition)){
                    var cached=el.Cached;
                    if(cached.IsOffscreen || !cached.IsEnabled && cached.ControlType==ControlType.Edit)continue;
                    var r=cached.BoundingRectangle;
                    if(r.IsEmpty||r.Bottom<window.Bottom-260*scale||r.Width<1||r.Height<1)continue;
                    var box=Rectangle.FromLTRB((int)Math.Round(r.Left),(int)Math.Round(r.Top),(int)Math.Round(r.Right),(int)Math.Round(r.Bottom));
                    if(cached.ControlType==ControlType.Edit)inputs.Add(box);else actions.Add(box);
                }
            }
            var matched=Choose(window,inputs,actions,scale);
            if(matched.HasValue || actions.Count<3)return matched;
            // A button grid in Settings is never evidence of a composer.
            var names=new[]{"发送消息","发送提示","听写","停止生成","添加文件和更多内容","添加照片和文件","开始语音模式","开始语音聊天",
                "Send message","Send prompt","Dictate","Stop generating","Start voice mode","Add files and more","Add photos and files"};
            var key=new AndCondition(new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.Button),
                new OrCondition(names.Select(name=>(Condition)new PropertyCondition(AutomationElement.NameProperty,name)).ToArray()));
            var found=new List<Rectangle>();
            using(request.Activate()){
                foreach(AutomationElement el in root.FindAll(TreeScope.Descendants,key)){
                    if(el.Cached.IsOffscreen)continue;
                    var r=el.Cached.BoundingRectangle;
                    if(!r.IsEmpty)found.Add(Rectangle.FromLTRB((int)Math.Round(r.Left),(int)Math.Round(r.Top),
                        (int)Math.Round(r.Right),(int)Math.Round(r.Bottom)));
                }
            }
            return Choose(window,new Rectangle[0],actions,scale,found);
        }
    }
}
