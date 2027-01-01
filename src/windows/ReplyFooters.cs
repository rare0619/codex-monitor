using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading.Tasks;
using System.Windows.Automation;
using System.Windows.Forms;

namespace CodexMonitor {
    sealed class AgentUsage {
        public string label {get;set;}
        public long input {get;set;}
        public long output {get;set;}
        public long? cached {get;set;}
        public long total {get;set;}
        public double? hit {get;set;}
        public double? usd {get;set;}
        public int missing {get;set;}
        internal static bool Combined(AgentUsage[] rows){return rows!=null && rows.Length>1;}
        // Only the detail table needs a common summary row. The two compact
        // readouts already receive summed values directly from the collector.
        internal static AgentUsage Sum(AgentUsage[] rows){
            var sum=new AgentUsage{label="合计",cached=0};
            foreach(var row in rows){
                sum.input+=row.input;sum.output+=row.output;sum.total+=row.total;
                if(row.input>0)sum.cached+=row.cached;
                if(row.usd.HasValue)sum.usd=(sum.usd??0)+row.usd;
                sum.missing+=row.usd==null && row.total>0?Math.Max(row.missing,1):row.missing;
            }
            if(sum.input>0)sum.hit=100.0*sum.cached/sum.input;
            return sum;
        }
    }

    sealed class ReplyUsage {
        public long end {get;set;}
        public long? total {get;set;}
        public double? hit {get;set;}
        public double? usd {get;set;}
        public int missing {get;set;}
        public AgentUsage[] agents {get;set;}
        internal string Clock {get{return DateTimeOffset.FromUnixTimeMilliseconds(end).ToLocalTime().ToString("HH:mm",CultureInfo.InvariantCulture);}}
    }

    static class ReplyInk {
        static readonly CultureInfo En=CultureInfo.InvariantCulture;
        internal static string Tokens(long? n){
            if(!n.HasValue||n.Value<0)return "—";
            double x=n.Value;int unit=0;
            while(x>=999.995 && unit<6){unit++;x/=1000;}
            return x.ToString("0.##",En)+(unit==0?"":" KMBTPE"[unit].ToString());
        }
        internal static string Money(ReplyUsage v){
            return Money(v.usd,v.missing);
        }
        internal static string Money(double? amount,int missing){
            if(!amount.HasValue)return "未计价";
            double usd=amount.Value;
            return (usd>0 && usd<0.0001?"<$0.0001":"≈$"+usd.ToString(usd>0&&usd<0.01?"0.0000":"0.00",En))+(missing>0?"*":"");
        }
        // A single line, with the type size and neutral ink of the time label.
        // Compact versions shorten labels before reducing the text size.
        internal static Bitmap Paint(ReplyUsage v,int space,float dpi,bool dark){
            if(space<112*dpi)return null;
            Color label=dark?Color.FromArgb(157,162,173):Color.FromArgb(120,127,138);
            Color number=dark?Color.FromArgb(198,201,208):Color.FromArgb(82,91,103);
            Color cache=dark?Color.FromArgb(127,196,155):Color.FromArgb(38,128,83);
            using(var font=new Font("Microsoft YaHei UI",12,GraphicsUnit.Pixel))
            using(var family=font.FontFamily)
            using(var fmt=StringFormat.GenericTypographic){
                bool combined=AgentUsage.Combined(v.agents);
                for(int mode=0;mode<(combined?5:3);mode++){
                    // Leave a hover target even when a narrow chat has room
                    // for only the token total beside the reply timestamp.
                    var words=mode==4?new[]{"合计 "+Tokens(v.total)+" Token"}:
                        new[]{(combined?"合计 ":"")+Tokens(v.total)+(mode>=2?"":" Token"),
                        (mode==0?"缓存命中 ":mode==3?"":"命中 ")+InlineMeter.Percent(v.hit),Money(v)};
                    float size=mode>=2?10.6f:11.6f;
                    float gap=mode==0?17:mode==1?13:10;
                    float w=4;
                    var lengths=new float[words.Length];
                    for(int i=0;i<words.Length;i++)using(var shape=new GraphicsPath()){
                        shape.AddString(words[i],family,0,size,PointF.Empty,fmt);
                        lengths[i]=shape.GetBounds().Right+1;w+=lengths[i];
                    }
                    int px=(int)Math.Ceiling((w+(words.Length-1)*gap)*dpi);
                    if(px>space)continue;
                    var bmp=new Bitmap(px,(int)Math.Ceiling(20*dpi),PixelFormat.Format32bppPArgb);
                    using(var g=Graphics.FromImage(bmp))
                    using(var separator=new SolidBrush(Color.FromArgb(145,label))){
                        g.SmoothingMode=SmoothingMode.AntiAlias;
                        g.PixelOffsetMode=PixelOffsetMode.HighQuality;
                        g.ScaleTransform(dpi,dpi);
                        float x=1;
                        for(int i=0;i<words.Length;i++){
                            if(i>0){g.FillEllipse(separator,x+gap/2-1.15f,9,2.3f,2.3f);x+=gap;}
                            using(var shape=new GraphicsPath())
                            using(var brush=new SolidBrush(i==1&&v.hit.HasValue?cache:i==2?label:number)){
                                shape.AddString(words[i],family,0,size,PointF.Empty,fmt);
                                var bounds=shape.GetBounds();
                                using(var translate=new Matrix()){
                                    translate.Translate(x,10-bounds.Y-bounds.Height/2);shape.Transform(translate);
                                }
                                g.FillPath(brush,shape);
                            }
                            x+=lengths[i];
                        }
                    }
                    return bmp;
                }
            }
            return null;
        }
    }

    // Position against the actual text, inside the visible part of the host.
    // A narrow window uses two lines per agent. Extra pages rotate so the
    // overlay never needs click targets or interception of the scroll wheel.
    struct AgentLayout {
        internal Rectangle area;
        internal float scale;
        internal int first,count,page,pages,pitch,header;
        internal bool compact,summary;
        internal static AgentLayout Place(Rectangle anchor,Rectangle client,float dpi,int agents,long elapsed){
            var a=new AgentLayout();
            if(agents<2 || client.Width<200 || !client.IntersectsWith(anchor))return a;
            int gap=(int)Math.Ceiling(3*dpi);
            int up=anchor.Top-client.Top-gap,down=client.Bottom-anchor.Bottom-gap;
            int room=Math.Max(up,down);
            if(room<68)return a;
            a.scale=Math.Min(dpi,Math.Min(client.Width/300f,room/88f));
            a.compact=client.Width<500*a.scale;
            a.pitch=a.compact?46:26;
            a.header=a.compact?30:50;
            int capacity=Math.Min(9,((int)Math.Floor(room/a.scale)-a.header-10)/a.pitch);
            if(capacity<1)return a;
            a.summary=capacity>1;
            int perPage=a.summary?capacity-1:1;
            int entries=agents+(a.summary?0:1);
            a.pages=(entries+perPage-1)/perPage;
            a.page=(int)(Math.Max(0,elapsed)/4500%a.pages);
            a.first=a.page*perPage;
            a.count=Math.Min(perPage,entries-a.first);
            int width=(int)Math.Round((a.compact?300:500)*a.scale);
            int height=(int)Math.Round((a.header+a.pitch*(a.count+(a.summary?1:0))+10)*a.scale);
            int x=Math.Max(client.Left,Math.Min(client.Right-width,anchor.Left+(anchor.Width-width)/2));
            int y=height<=up?anchor.Top-gap-height:anchor.Bottom+gap;
            a.area=new Rectangle(x,y,width,height);
            return a;
        }
    }

    sealed class AgentTip:MeterLayer {
        AgentUsage[] last;
        Rectangle anchor;
        IntPtr host;
        long turn,started;
        bool dark,prior;
        AgentLayout layout;
        internal void Clear(){Conceal();last=null;}
        internal void Update(IntPtr window,Rectangle client,Rectangle row,float dpi,bool night,
                             AgentUsage[] agents,long id,bool previous=false){
            var cursor=Cursor.Position;
            if(!AgentUsage.Combined(agents)||!RateTarget.IsOver(window,row,cursor)){
                Clear();return;
            }
            var work=Screen.FromPoint(cursor).WorkingArea;
            ShowAt(window,Rectangle.Intersect(client,work),row,dpi,night,agents,id,previous);
        }
        internal void ShowAt(IntPtr window,Rectangle client,Rectangle row,float dpi,bool night,
                             AgentUsage[] agents,long id,bool previous){
            long tick=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
            if(!visible||host!=window||anchor!=row||turn!=id||prior!=previous){
                Clear();FollowWindow(window);host=window;anchor=row;turn=id;prior=previous;started=tick;
            }
            var next=AgentLayout.Place(row,client,dpi,agents.Length,tick-started);
            if(next.area.IsEmpty){Clear();return;}
            if(visible && last==agents && dark==night && layout.area==next.area && layout.page==next.page){
                Move(next.area.Location);return;
            }
            using(var image=Paint(next,agents,night,previous)){
                if(!Present(image,next.area.Location)){Clear();return;}
            }
            last=agents;dark=night;layout=next;
        }
        static void Cell(Graphics g,Font font,Brush ink,string text,float left,float right,float y,bool alignRight){
            using(var fmt=new StringFormat{FormatFlags=StringFormatFlags.NoWrap,LineAlignment=StringAlignment.Center,
                Trimming=StringTrimming.EllipsisCharacter,Alignment=alignRight?StringAlignment.Far:StringAlignment.Near})
                g.DrawString(text,font,ink,new RectangleF(left,y-10,right-left,20),fmt);
        }
        static readonly int[] Columns={14,123,200,272,338,403,488};
        static readonly string[] Headings={"代理","总 Token","输入","输出","命中率","估算费用"};
        static void Cells(Graphics g,Font font,Brush text,Brush green,float y,string[] values){
            for(int j=0;j<values.Length;j++)
                Cell(g,font,j==4 && values[j]!="—"?green:text,values[j],Columns[j],Columns[j+1]-3,y,j!=0);
        }
        internal static Bitmap Paint(AgentLayout a,AgentUsage[] agents,bool dark,bool prior){
            int factor=a.scale<1.5f?2:1;
            int w=a.area.Width,h=a.area.Height,width=a.compact?300:500;
            float height=h/a.scale;
            var total=AgentUsage.Sum(agents);
            var result=new Bitmap(w*factor,h*factor,PixelFormat.Format32bppPArgb);
            using(var g=Graphics.FromImage(result))
            using(var face=new Font("Microsoft YaHei UI",12,FontStyle.Regular,GraphicsUnit.Pixel))
            using(var strong=new Font(face,FontStyle.Bold))
            using(var small=new Font(face.FontFamily,11,FontStyle.Regular,GraphicsUnit.Pixel))
            using(var ink=new SolidBrush(dark?Color.FromArgb(241,243,246):Color.FromArgb(35,41,50)))
            using(var muted=new SolidBrush(dark?Color.FromArgb(179,184,197):Color.FromArgb(95,103,118)))
            using(var green=new SolidBrush(dark?Color.FromArgb(148,214,133):Color.FromArgb(28,119,67)))
            using(var edge=new Pen(dark?Color.FromArgb(76,78,85):Color.FromArgb(214,219,225),1))
            using(var fill=new SolidBrush(dark?Color.FromArgb(37,38,43):Color.White))
            using(var shape=new GraphicsPath()){
                g.ScaleTransform(a.scale*factor,a.scale*factor);
                g.SmoothingMode=SmoothingMode.AntiAlias;
                g.TextRenderingHint=System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
                shape.AddArc(2,2,20,20,180,90);shape.AddArc(width-22,2,20,20,270,90);
                shape.AddArc(width-22,height-22,20,20,0,90);shape.AddArc(2,height-22,20,20,90,90);
                shape.CloseFigure();g.FillPath(fill,shape);g.DrawPath(edge,shape);
                Cell(g,strong,ink,prior?"上次用量":"本轮用量",14,87,18,false);
                string status=total.missing>0?"* 部分未计价":"";
                if(a.pages>1)status+="   自动翻页 "+(a.page+1)+"/"+a.pages;
                Cell(g,small,muted,status,87,width-15,18,true);
                if(!a.compact)Cells(g,small,muted,muted,39,Headings);
                g.DrawLine(edge,14,a.header,width-14,a.header);
                for(int i=0;i<a.count+(a.summary?1:0);i++){
                    bool sum=i==a.count || a.first+i==agents.Length;
                    var v=sum?total:agents[a.first+i];
                    float y=a.header+i*a.pitch;
                    if(i>0 && (sum||a.compact))g.DrawLine(edge,14,y,width-14,y);
                    var f=sum?strong:face;
                    string name=String.IsNullOrWhiteSpace(v.label)?"子代理":v.label.Replace('\r',' ').Replace('\n',' ');
                    string input=ReplyInk.Tokens(v.input),output=ReplyInk.Tokens(v.output),hit=InlineMeter.Percent(v.hit);
                    string tokens=ReplyInk.Tokens(v.total),price=v.total==0&&v.usd==null?"—":ReplyInk.Money(v.usd,v.missing);
                    if(a.compact){
                        Cell(g,f,ink,name,14,115,y+13,false);
                        Cell(g,f,ink,tokens+" Token",115,201,y+13,true);
                        Cell(g,f,ink,price,201,286,y+13,true);
                        Cell(g,small,muted,"输入 "+input,14,110,y+33,false);
                        Cell(g,small,muted,"输出 "+output,110,202,y+33,false);
                        Cell(g,small,v.hit.HasValue?green:muted,"命中 "+hit,202,286,y+33,true);
                    }else Cells(g,f,ink,green,y+a.pitch/2,new[]{name,tokens,input,output,hit,price});
                }
            }
            if(factor==1)return result;
            var scaled=new Bitmap(w,h,PixelFormat.Format32bppPArgb);
            using(result)using(var g=Graphics.FromImage(scaled)){
                g.CompositingMode=CompositingMode.SourceCopy;
                g.PixelOffsetMode=PixelOffsetMode.HighQuality;
                g.InterpolationMode=InterpolationMode.HighQualityBilinear;
                g.DrawImage(result,0,0,w,h);
            }
            return scaled;
        }
    }

    static class ReplyLayout {
        internal sealed class Anchor {
            internal Rectangle area;
            internal AutomationElement element;
            internal string clock;
            internal ReplyUsage usage;
            internal int index;
        }
        static int Mid(Rectangle r){return r.Top+r.Height/2;}
        static Rectangle Bounds(System.Windows.Rect r){
            return r.IsEmpty?Rectangle.Empty:Rectangle.FromLTRB((int)Math.Round(r.Left),(int)Math.Round(r.Top),(int)Math.Round(r.Right),(int)Math.Round(r.Bottom));
        }
        // Only consider a short time label immediately following a row of
        // tightly spaced, equally aligned action buttons. Ignore prose, clocks
        // in the sidebar and dates in a right-hand dashboard.
        internal static bool InChat(Rectangle r,Rectangle host,Slot slot,float dpi){
            return r.Width>=19*dpi && r.Width<=102*dpi && r.Height>=8*dpi && r.Height<=35*dpi &&
                r.Top>=host.Top+46*dpi && r.Bottom<=slot.MidY-55*dpi &&
                r.Left>=slot.Left-12*dpi && r.Left<=slot.Left+310*dpi && r.Right<slot.Right-100*dpi;
        }
        internal static bool HasActions(Rectangle t,IEnumerable<Rectangle> buttons,float dpi){
            var icons=buttons.Where(b=>b.Width>=10*dpi&&b.Width<=42*dpi&&b.Height>=10*dpi&&b.Height<=42*dpi
                 && Math.Abs(Mid(b)-Mid(t))<=6*dpi&&b.Right<=t.Left+3*dpi&&b.Left>=t.Left-205*dpi)
                 .OrderByDescending(b=>b.Left);
            int count=0,last=t.Left;
            foreach(var b in icons){
                int middle=b.Left+b.Width/2;
                int step=last-middle;
                if(step<10*dpi)continue;
                if(step>43*dpi)break;
                last=middle;
                if(++count>=3)return true;
            }
            return false;
        }
        internal static string AsClock(string s){
            if(String.IsNullOrWhiteSpace(s)||s.Length>32)return null;
            DateTime time;
            return DateTime.TryParseExact(s.Trim(),new[]{"H:mm","HH:mm","h:mm tt","hh:mm tt"},CultureInfo.InvariantCulture,DateTimeStyles.AllowWhiteSpaces,out time)
                ?time.ToString("HH:mm",CultureInfo.InvariantCulture):null;
        }
        // Use both ends of the chronological sequence. When two different
        // assignments fit the same minute it is safer to leave that row blank.
        internal static void Bind(List<Anchor> anchors,ReplyUsage[] turns){
            foreach(var a in anchors)a.usage=null;
            var ordered=anchors.OrderBy(a=>a.area.Top).ToList();
            var known=new HashSet<string>(turns.Select(t=>t.Clock));
            ordered.RemoveAll(a=>!known.Contains(a.clock));
            var earliest=new int[ordered.Count];
            var latest=new int[ordered.Count];
            int j=0;
            for(int i=0;i<ordered.Count;i++){
                while(j<turns.Length && turns[j].Clock!=ordered[i].clock)j++;
                if(j==turns.Length)return;
                earliest[i]=j++;
            }
            j=turns.Length-1;
            for(int i=ordered.Count-1;i>=0;i--){
                while(j>=0 && turns[j].Clock!=ordered[i].clock)j--;
                if(j<0)return;
                latest[i]=j--;
            }
            for(int i=0;i<ordered.Count;i++)if(earliest[i]==latest[i]){
                ordered[i].index=earliest[i];ordered[i].usage=turns[earliest[i]];
            }
        }

        internal static readonly bool diagnostic=Environment.GetEnvironmentVariable("CODEX_MONITOR_CHECK_LAYOUT")=="1";
        internal static void Report(string status){
            if(!diagnostic)return;
            try{File.WriteAllText(Path.Combine(Program.Local,"ending-layout.txt"),status);}
            catch(IOException){}catch(UnauthorizedAccessException){}
        }
        internal static List<Anchor> Find(IntPtr hwnd,Rectangle window,Slot slot,float dpi,ReplyUsage[] turns){
            var root=AutomationElement.FromHandle(hwnd);
            var found=new List<Anchor>();
            if(root==null)return found;
            var watch=System.Diagnostics.Stopwatch.StartNew();
            var types=new[]{ControlType.Button,ControlType.Text,ControlType.SplitButton};
            var filter=new AndCondition(new PropertyCondition(AutomationElement.IsOffscreenProperty,false),
                new OrCondition(types.Select(t=>(Condition)new PropertyCondition(AutomationElement.ControlTypeProperty,t)).ToArray()));
            var req=new CacheRequest{TreeScope=TreeScope.Element};
            req.Add(AutomationElement.BoundingRectangleProperty);
            req.Add(AutomationElement.ControlTypeProperty);
            var buttons=new List<Rectangle>();
            var candidates=new List<Anchor>();
            using(req.Activate()){
                foreach(AutomationElement el in root.FindAll(TreeScope.Descendants,filter)){
                    var r=Bounds(el.Cached.BoundingRectangle);
                    if(r.IsEmpty||!window.IntersectsWith(r))continue;
                    if(el.Cached.ControlType!=ControlType.Text)buttons.Add(r);
                    if(InChat(r,window,slot,dpi))candidates.Add(new Anchor{area=r,element=el});
                }
            }
            int groups=0;
            foreach(var candidate in candidates){
                if(!HasActions(candidate.area,buttons,dpi))continue;
                groups++;
                candidate.clock=AsClock(candidate.element.Current.Name);
                if(candidate.clock==null||found.Any(f=>Math.Abs(Mid(f.area)-Mid(candidate.area))<5*dpi))continue;
                found.Add(candidate);
            }
            Bind(found,turns);
            Report("completed="+turns.Length+" buttons="+buttons.Count+" compact="+candidates.Count+
                " actions="+groups+" clocks="+found.Count+" bound="+found.Count(a=>a.usage!=null)+" ms="+watch.ElapsedMilliseconds);
            return found.Where(a=>a.usage!=null).OrderBy(a=>a.area.Top).ToList();
        }
        internal static List<Anchor> Follow(List<Anchor> previous,Rectangle window,Slot slot,float dpi){
            var output=new List<Anchor>();
            // Batch the three changing properties in one UIA round trip per
            // known clock. Never rescan the conversation for every scroll tick.
            var req=new CacheRequest{TreeScope=TreeScope.Element,AutomationElementMode=AutomationElementMode.None};
            req.Add(AutomationElement.IsOffscreenProperty);
            req.Add(AutomationElement.BoundingRectangleProperty);
            req.Add(AutomationElement.NameProperty);
            foreach(var a in previous){
                var props=a.element.GetUpdatedCache(req).Cached;
                if(props.IsOffscreen)continue;
                var r=Bounds(props.BoundingRectangle);
                if(!InChat(r,window,slot,dpi)||AsClock(props.Name)!=a.clock)continue;
                output.Add(new Anchor{element=a.element,clock=a.clock,usage=a.usage,area=r,index=a.index});
            }
            return output;
        }
    }

    sealed class ReplyFooters:IDisposable {
        class Line:MeterLayer {
            internal string stamp;
            internal Rectangle bounds;
            internal void Clear(){Conceal();stamp=null;bounds=Rectangle.Empty;}
            internal void Render(ReplyLayout.Anchor anchor,int edge,float scale,bool dark){
                var r=anchor.area;
                int x=r.Right+(int)Math.Round(10*scale),space=edge-x;
                var p=new Point(x,r.Top+(r.Height-(int)Math.Ceiling(20*scale))/2);
                var v=anchor.usage;
                var key=v.end+"|"+v.total+"|"+v.hit+"|"+v.usd+"|"+v.missing+"|"+space+"|"+dark+"|"+AgentUsage.Combined(v.agents);
                if(visible && key==stamp){
                    Move(p);
                    if(visible)bounds.Location=p;else Clear();
                    return;
                }
                using(var bmp=ReplyInk.Paint(v,space,scale,dark)){
                    if(bmp==null||!Present(bmp,p)){Clear();return;}
                    stamp=key;bounds=new Rectangle(p,bmp.Size);
                }
            }
        }
        readonly Timer timer=new Timer{Interval=92};
        readonly List<Line> lines=new List<Line>();
        readonly AgentTip details=new AgentTip();
        List<ReplyLayout.Anchor> previous=new List<ReplyLayout.Anchor>();
        IntPtr host;
        Rectangle viewport;
        Slot slot;
        int view,palette,epoch,hostGeneration,pending;
        float scale;
        ReplyUsage[] turns;
        long scanAt,lastTick;
        bool scanning,following,disposed;
        static long Now{get{return DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();}}
        internal ReplyFooters(){timer.Tick+=(s,e)=>Poll();}
        internal void Update(IntPtr h,Rectangle rc,Slot area,Reading data,float dpi,int theme){
            var items=data.replies;
            if(items==null||items.Length==0){Reset();return;}
            if(view!=data.view || h!=host || viewport!=rc || palette!=theme ||
                area.Left!=slot.Left || area.Right!=slot.Right || area.MidY!=slot.MidY ||
                scale!=dpi || turns==null || items.Length!=turns.Length || !SameTurns(items)){
                Reset();host=h;viewport=rc;view=data.view;scale=dpi;palette=theme;
                slot=area;turns=items;timer.Start();Poll();
            }else turns=items;
        }
        bool SameTurns(ReplyUsage[] items){
            if(items!=turns)for(int i=0;i<items.Length;i++)if(items[i].end!=turns[i].end)return false;
            return true;
        }
        void Clear(){
            details.Clear();
            foreach(var line in lines)line.Clear();
        }
        void Hover(){
            var p=Cursor.Position;
            for(int i=0;i<previous.Count;i++){
                var bounds=lines[i].bounds;
                if(!bounds.Contains(p))continue;
                var v=previous[i].usage;
                details.Update(host,viewport,bounds,scale,palette==1,v.agents,v.end);
                return;
            }
            details.Clear();
        }
        internal void Reset(bool hostChanged=false){
            if(hostChanged){hostGeneration++;scanning=following=false;}
            if(!timer.Enabled && host==IntPtr.Zero)return;
            timer.Stop();epoch++;host=IntPtr.Zero;turns=null;scanAt=0;previous=new List<ReplyLayout.Anchor>();Clear();
        }
        void Poll(){
            if(disposed||!HostWindow.Displayable(host)){Reset();return;}
            if(previous.Count>0 && Now-lastTick>900)Clear();
            else Hover();
            if(!scanning && Now>=scanAt)Refresh(true);
            else if(previous.Count>0 && !following)Refresh(false);
        }
        async void Refresh(bool discover){
            // One scan and one follow per host, with room for the old host
            // to finish. Ordinary scrolling never releases the busy flags.
            if(pending>=4)return;
            pending++;
            int token=epoch,generation=hostGeneration;
            var h=host;var rc=viewport;var area=slot;var dpi=scale;var data=turns;var old=previous;
            if(discover)scanning=true;else following=true;
            try{
                var result=await Task.Run(()=>{
                    var anchors=discover?ReplyLayout.Find(h,rc,area,dpi,data):old;
                    return ReplyLayout.Follow(anchors,rc,area,dpi);
                });
                if(disposed||generation!=hostGeneration||token!=epoch||(!discover && previous!=old))return;
                if(!HostWindow.Displayable(h)){Reset();return;}
                if(discover)scanAt=Now+(result.Count==0?1150:4500);
                else if(result.Count!=old.Count)scanAt=0;
                else if(result.Count>0 && result[0].area.Top!=old[0].area.Top)scanAt=Math.Min(scanAt,Now+180);
                // UIA only tracks positions. Late child events and repricing
                // can change both totals and agent rows without a new clock.
                foreach(var a in result)a.usage=turns[a.index];
                previous=result;
                while(lines.Count<result.Count)lines.Add(new Line());
                for(int i=0;i<lines.Count;i++){
                    lines[i].FollowWindow(h);
                    if(i<result.Count)lines[i].Render(result[i],Math.Min(rc.Right-6,area.Right),dpi,palette==1);
                    else lines[i].Clear();
                }
                Hover();
                if(discover && ReplyLayout.diagnostic){
                    try{File.AppendAllText(Path.Combine(Program.Local,"ending-layout.txt")," drawn="+lines.Count(x=>x.stamp!=null));}
                    catch(IOException){}catch(UnauthorizedAccessException){}
                }
                lastTick=Now;
            }catch(Exception ex){
                if(!disposed&&generation==hostGeneration&&token==epoch&&(discover||previous==old)){
                    Clear();previous=new List<ReplyLayout.Anchor>();scanAt=Now+600;
                    ReplyLayout.Report("unavailable "+ex.GetType().Name);
                }
            }finally{
                pending--;
                if(generation==hostGeneration){if(discover)scanning=false;else following=false;}
            }
        }
        public void Dispose(){
            disposed=true;Reset();timer.Dispose();details.Dispose();foreach(var line in lines)line.Dispose();lines.Clear();
        }
    }
}
