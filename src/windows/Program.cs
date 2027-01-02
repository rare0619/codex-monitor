using System;
using System.Diagnostics;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Windows.Forms;

[assembly: AssemblyTitle("Codex Monitor")]
[assembly: AssemblyProduct("Codex Monitor for Windows")]
[assembly: AssemblyVersion("2.13.0.0")]

namespace CodexMonitor {
    static class Program {
        internal static readonly string Root = StorageRoot();
        internal static readonly string Local = Path.Combine(Root, "local");
        internal static readonly string Assets = Path.Combine(Local, "desktop");
        internal static readonly string Native = Path.Combine(Assets,"WebView2Loader.dll");
        internal static readonly string Status = Path.Combine(Local, "status.json");
        internal static readonly string Dashboard = Path.Combine(Assets, "dashboard.html");
        internal static EventWaitHandle OpenPanel;
        internal static EventWaitHandle ShowWidget, HideWidget, ExitWidget, Reconnect;
        static readonly string Key = InstanceKey();
        [DllImport("user32.dll")] static extern bool SetProcessDPIAware();

        static string StorageRoot() {
            string custom=Environment.GetEnvironmentVariable("CODEX_MONITOR_ROOT");
            if(!String.IsNullOrWhiteSpace(custom))
                return Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory,custom));
            string appData=Environment.GetEnvironmentVariable("LOCALAPPDATA");
            if(String.IsNullOrWhiteSpace(appData))
                appData=Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            if(String.IsNullOrWhiteSpace(appData))throw new DirectoryNotFoundException("无法找到 Windows 本地应用数据目录。");
            return Path.GetFullPath(Path.Combine(appData,"CodexMonitor"));
        }
        // An isolated data directory must never receive --show / --exit events
        // intended for another installation or test profile.
        static string InstanceKey() {
            string canonical=Root.TrimEnd('\\','/').ToUpperInvariant();
            using(var hash=SHA256.Create()){
                byte[] bytes=hash.ComputeHash(Encoding.UTF8.GetBytes(canonical));
                return @"Local\CodexMonitor.Windows."+BitConverter.ToString(bytes,0,16).Replace("-","");
            }
        }
        internal static byte[] Resource(string name) {
            using (var f=typeof(Program).Assembly.GetManifestResourceStream(name)) {
                if(f==null) throw new FileNotFoundException(name);
                using(var b=new MemoryStream()) { f.CopyTo(b);return b.ToArray(); }
            }
        }
        static Assembly LoadDependency(object sender, ResolveEventArgs e) {
            string name=new AssemblyName(e.Name).Name;
            if(name!="Microsoft.Web.WebView2.WinForms" && name!="Microsoft.Web.WebView2.Core")return null;
            return Assembly.Load(Resource(name+".dll"));
        }
        static void Unpack() {
            Directory.CreateDirectory(Assets);
            foreach(string name in new[]{"monitor.cjs","metrics.cjs","usage.cjs","active-turn.cjs","session-notices.cjs","wsl-session.cjs","wsl-history.cjs","turns.cjs","storage.cjs","prices.cjs","price-parser.cjs","price-sync.cjs","quota-sync.cjs","api-prices.json","errors.cjs","panel.cjs","dashboard.html","dashboard.css",
                "dashboard.js","icon.png","WebView2Loader.dll","WebView2-LICENSE.txt"}) {
                string dest=Path.Combine(Assets,name);
                byte[] content=Resource(name);
                if(name=="dashboard.html")
                    content=Encoding.UTF8.GetBytes(Encoding.UTF8.GetString(content).Replace("../../plugin/assets/icon.png","icon.png"));
                if(name=="dashboard.js") {
                    string js=Encoding.UTF8.GetString(content).Replace("local/data.js?v=","../data.js?v=");
                    content=Encoding.UTF8.GetBytes(js);
                }
                if(File.Exists(dest) && System.Linq.Enumerable.SequenceEqual(content,File.ReadAllBytes(dest)))continue;
                string temp=dest+".new";
                File.WriteAllBytes(temp,content);
                if(File.Exists(dest))File.Replace(temp,dest,null);
                else File.Move(temp,dest);
            }
        }
        static string NodeIn(string directory) {
            try {
                // Skip empty / relative PATH entries. Never launch a node.exe
                // from whichever working directory happened to start the app.
                string dir=Environment.ExpandEnvironmentVariables(directory.Trim().Trim('"'));
                if(!Path.IsPathRooted(dir)||Path.GetPathRoot(dir).Length<3)return null;
                string exe=Path.Combine(dir,"node.exe");
                if(File.Exists(exe)&&FileVersionInfo.GetVersionInfo(exe).FileMajorPart>=24)return exe;
            } catch(ArgumentException){}catch(IOException){}catch(UnauthorizedAccessException){}
            catch(NotSupportedException){}catch(System.ComponentModel.Win32Exception){}
            return null;
        }
        internal static string NodeExe() {
            string home=Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
            string node=NodeIn(Path.Combine(home,@".cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin"));
            if(node!=null)return node;
            foreach(string dir in (Environment.GetEnvironmentVariable("PATH")??"").Split(Path.PathSeparator)){
                node=NodeIn(dir);
                if(node!=null)return node;
            }
            node=NodeIn(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),"nodejs"));
            if(node!=null)return node;
            throw new FileNotFoundException("找不到 Node.js 24 或更高版本。请检查 Codex 运行时，或安装 Node.js 24 并将其添加到 PATH。");
        }
        [STAThread]
        static int Main(string[] args) {
            SetProcessDPIAware();
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            AppDomain.CurrentDomain.AssemblyResolve+=LoadDependency;
            try {
                using(OpenPanel=new EventWaitHandle(false,EventResetMode.AutoReset,Key+".Dashboard"))
                using(ShowWidget=new EventWaitHandle(false,EventResetMode.AutoReset,Key+".Show"))
                using(HideWidget=new EventWaitHandle(false,EventResetMode.AutoReset,Key+".Hide"))
                using(ExitWidget=new EventWaitHandle(false,EventResetMode.AutoReset,Key+".Exit"))
                using(Reconnect=new EventWaitHandle(false,EventResetMode.AutoReset,Key+".Reconnect"))
                using(var guard=new Mutex(false,Key)) {
                    bool owned;
                    try { owned=guard.WaitOne(0); } catch(AbandonedMutexException){owned=true;}
                    bool hide=Array.IndexOf(args,"--hide")>=0, exit=Array.IndexOf(args,"--exit")>=0;
                    bool agent=Array.IndexOf(args,"--agent")>=0;
                    bool status=Array.IndexOf(args,"--status")>=0;
                    if(!owned){
                        if(!status) (hide?HideWidget:exit?ExitWidget:agent?Reconnect:Array.IndexOf(args,"--show")>=0?ShowWidget:OpenPanel).Set();
                        return 0;
                    }
                    try {
                        if(status || hide || exit)return 3;
                        Unpack();
                        using(var widget=new Widget(agent)) {
                            if(Array.IndexOf(args,"--dashboard")>=0) OpenPanel.Set();
                            Application.Run(widget);
                        }
                    } finally { guard.ReleaseMutex(); }
                }
                return 0;
            } catch(Exception ex) {
                MessageBox.Show(ex.GetBaseException().Message,"Codex Monitor · 无法启动",MessageBoxButtons.OK,MessageBoxIcon.Error);
                return 1;
            }
        }
    }

    sealed class Collector : IDisposable {
        Process process;
        internal bool Running {get{return process!=null && !process.HasExited;}}
        volatile int lastScan;
        internal volatile bool Ready;
        internal bool Stalled {get{return Running && unchecked((uint)(Environment.TickCount-lastScan))>180000;}}
        internal void StopStalled(){
            // Only the collector launched by this monitor is eligible.
            if(!Stalled)return;
            try{process.Kill();}
            catch(InvalidOperationException){}catch(System.ComponentModel.Win32Exception){}
        }
        string appearance="system";
        bool active;
        internal volatile bool VisibleTab;
        internal volatile SessionNotice[] Notices;
        volatile Reading reading;
        readonly System.Web.Script.Serialization.JavaScriptSerializer decoder=new System.Web.Script.Serialization.JavaScriptSerializer();
        internal Reading CurrentReading {
            get{
                var v=reading;
                return v!=null && unchecked((uint)(Environment.TickCount-v.received))<3200 && Running?v:null;
            }
        }
        void OnReport(object sender,DataReceivedEventArgs e){
            if(!ReferenceEquals(sender,process))return;
            if(e.Data==null){VisibleTab=false;reading=null;Notices=null;return;}
            if(e.Data=="scan-ok"){lastScan=Environment.TickCount;Ready=true;return;}
            if(e.Data=="visible"||e.Data=="hidden"){VisibleTab=e.Data=="visible";return;}
            if(e.Data.StartsWith("notices ",StringComparison.Ordinal)){
                try{Notices=decoder.Deserialize<SessionNotice[]>(e.Data.Substring(8));}
                catch(ArgumentException){}catch(InvalidOperationException){}
                return;
            }
            if(!e.Data.StartsWith("meter "))return;
            try{
                var v=e.Data=="meter null"?null:decoder.Deserialize<Reading>(e.Data.Substring(6));
                if(v!=null)v.received=Environment.TickCount;
                reading=v;
            }catch(ArgumentException){reading=null;}catch(InvalidOperationException){reading=null;}
        }
        internal void Acknowledge(SessionNotice item){
            if(!Running)return;
            var receipt=new {item.thread,item.host,item.turn};
            try{
                process.StandardInput.WriteLine("ack "+new System.Web.Script.Serialization.JavaScriptSerializer().Serialize(receipt));
                process.StandardInput.Flush();
            }catch(IOException){}catch(InvalidOperationException){}
        }
        internal void Dashboard(bool value){
            active=value;
            if(!Running)return;
            try{process.StandardInput.WriteLine(value?"open":"close");process.StandardInput.Flush();}
            catch(IOException){}catch(InvalidOperationException){}
        }
        internal void Theme(string value){
            if(appearance==value)return;
            if(Running){
                try{process.StandardInput.WriteLine("theme "+value);process.StandardInput.Flush();}
                catch(IOException){return;}
                catch(InvalidOperationException){return;}
            }
            appearance=value;
        }
        internal void PollQuota(){
            try{
                if(!Running)return;
                process.StandardInput.WriteLine("quota");
                process.StandardInput.Flush();
            }catch(IOException){}catch(InvalidOperationException){}
        }
        // A widget started directly from Explorer may not inherit the CLI
        // path that Codex adds to its own shell and plugin processes.
        static string DesktopCli(){
            string cli=Environment.GetEnvironmentVariable("CODEX_APP_RUNTIME_CLI_PATH");
            if(!String.IsNullOrEmpty(cli) && File.Exists(cli))return cli;
            string apps=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),@"WindowsApps\OpenAI.Codex_");
            string candidate=null;
            foreach(var proc in Process.GetProcessesByName("codex"))using(proc){
                try{
                    var module=proc.MainModule;
                    if(module==null)continue;
                    string file=module.FileName;
                    if(file.StartsWith(apps,StringComparison.OrdinalIgnoreCase) &&
                        file.EndsWith(@"\app\resources\codex.exe",StringComparison.OrdinalIgnoreCase))candidate=file;
                }catch(InvalidOperationException){}catch(System.ComponentModel.Win32Exception){}catch(NotSupportedException){}
            }
            return candidate;
        }
        internal void Refresh() {
            if(Running) {process.StandardInput.WriteLine("refresh");process.StandardInput.Flush();return;}
            if(process!=null){
                var old=process;
                process=null;
                try{
                    // Keep just the most recent unexpected exit, without raw stderr or paths.
                    File.WriteAllText(Path.Combine(Program.Local,"collector-exit.txt"),
                        old.ExitTime.ToUniversalTime().ToString("o")+" 0x"+old.ExitCode.ToString("X8"));
                }catch(IOException){}catch(UnauthorizedAccessException){}catch(InvalidOperationException){}
                catch(System.ComponentModel.Win32Exception){}
                old.Dispose();
            }
            Ready=false;lastScan=Environment.TickCount;
            VisibleTab=false;Notices=null;reading=null;
            var settings=new ProcessStartInfo(Program.NodeExe(),"monitor.cjs --watch --windows --parent="+Process.GetCurrentProcess().Id){
                WorkingDirectory=Program.Assets, UseShellExecute=false,CreateNoWindow=true,
                WindowStyle=ProcessWindowStyle.Hidden,RedirectStandardInput=true,RedirectStandardError=true,RedirectStandardOutput=true,
                StandardOutputEncoding=Encoding.UTF8
            };
            settings.EnvironmentVariables["TEMP"]=Program.Local;
            settings.EnvironmentVariables["TMP"]=Program.Local;
            settings.EnvironmentVariables["CODEX_MONITOR_ROOT"]=Program.Root;
            settings.EnvironmentVariables.Remove("NODE_OPTIONS");
            string cli=DesktopCli();
            if(cli!=null)settings.EnvironmentVariables["CODEX_APP_RUNTIME_CLI_PATH"]=cli;
            process=Process.Start(settings);
            process.OutputDataReceived+=OnReport;
            process.BeginOutputReadLine();
            process.BeginErrorReadLine();
            process.StandardInput.WriteLine("theme "+appearance);process.StandardInput.Flush();
            if(active)Dashboard(true);
        }
        public void Dispose() {
            if(process==null)return;
            try {
                if(!process.HasExited){
                    process.StandardInput.Close();
                    if(!process.WaitForExit(1600)){process.Kill();process.WaitForExit(1500);}
                }
            } catch(InvalidOperationException){} finally{ process.Dispose(); process=null; }
        }
    }
}
