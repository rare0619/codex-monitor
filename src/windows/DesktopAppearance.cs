using System;
using System.IO;
using System.Text.RegularExpressions;
using Microsoft.Win32;

namespace CodexMonitor {
    // Only [desktop].appearanceTheme is needed. Never send the TOML to the renderer.
    sealed class DesktopAppearance {
        static readonly Regex Section=new Regex(@"^\s*\[\s*desktop\s*\]\s*(?:#.*)?$");
        static readonly Regex Setting=new Regex("^\\s*(desktop\\s*\\.\\s*)?appearanceTheme\\s*=\\s*([\"'])(light|dark|system)\\2\\s*(?:#.*)?$");
        readonly string path;
        long modified=-1;
        string preference="system";
        internal DesktopAppearance(){
            string home=Environment.GetEnvironmentVariable("CODEX_HOME");
            if(String.IsNullOrWhiteSpace(home))
                home=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile),".codex");
            path=Path.Combine(home,"config.toml");
        }
        internal static string Read(TextReader reader) {
            bool desktop=false,root=true;
            string line;
            while((line=reader.ReadLine())!=null){
                if(line.TrimStart().StartsWith("[")){desktop=Section.IsMatch(line);root=false;continue;}
                if(!desktop && !root)continue;
                var m=Setting.Match(line);
                if(m.Success && m.Groups[1].Success==root)return m.Groups[3].Value;
            }
            return "system";
        }
        internal string Get() {
            try {
                long t=File.GetLastWriteTimeUtc(path).Ticks;
                if(t!=modified){
                    if(!File.Exists(path))preference="system";
                    else using(var file=new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.ReadWrite|FileShare.Delete))
                    using(var input=new StreamReader(file))preference=Read(input);
                    modified=t;
                }
            }catch(IOException){}catch(UnauthorizedAccessException){}
            return preference;
        }
        internal static bool Dark(string mode) {
            if(mode!="system")return mode=="dark";
            try {
                return Object.Equals(Registry.GetValue(@"HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize",
                    "AppsUseLightTheme",1),0);
            }catch(System.Security.SecurityException){return false;}
            catch(UnauthorizedAccessException){return false;}
            catch(IOException){return false;}
        }
    }
}
