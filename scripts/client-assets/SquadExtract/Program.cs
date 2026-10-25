using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using CUE4Parse.Compression;
using CUE4Parse.Encryption.Aes;
using CUE4Parse.FileProvider;
using CUE4Parse.UE4.Assets.Exports.Texture;
using CUE4Parse.UE4.Objects.Core.Misc;
using CUE4Parse.UE4.Versions;
using CUE4Parse_Conversion.Textures;
using Newtonsoft.Json;
using SixLabors.ImageSharp;
using SixLabors.ImageSharp.PixelFormats;

// Reads the packages of the Squad game client (UE 5.7 IoStore containers, no AES key) with CUE4Parse.
//
// Usage: SquadExtract <mode> <paks folder> <output> [argument]
//   files    <paks> <file>             every path the containers hold, one per line
//   json     <paks> <folder> <regex>   the exports of every package whose path matches the regex, as JSON
//   tex      <paks> <folder> <regex>   the textures of every package whose path matches the regex, as PNG (mip 0)
//   texlist  <paks> <folder> <list>    like tex, for the packages named in the list file (`/Game/UI/HUD/...`, one per line)
// `tex` and `texlist` also write `_report.tsv` into the folder: path, width, height, pixel format, sha256 of the decoded RGBA pixels.
var mode = args[0];
var paks = args[1];
var outPath = args[2];
var listFile = mode == "texlist" ? args[3] : null;
var pattern = args.Length > 3 && listFile is null ? new Regex(args[3], RegexOptions.IgnoreCase) : null;
if (mode == "texlist") mode = "tex";

OodleHelper.Initialize();
TextureDecoder.UseAssetRipperTextureDecoder = true;
var provider = new DefaultFileProvider(paks, SearchOption.TopDirectoryOnly, new VersionContainer(EGame.GAME_Squad));
provider.Initialize();
provider.SubmitKey(new FGuid(), new FAesKey(new byte[32]));
Console.Error.WriteLine($"files: {provider.Files.Count}");
try { if (mode != "files") provider.LoadLocalization(ELanguage.English); } catch (Exception e) { Console.Error.WriteLine("no localization: " + e.Message); }

var settings = new JsonSerializerSettings { Formatting = Formatting.Indented, NullValueHandling = NullValueHandling.Include };
var wanted = listFile is null ? null : File.ReadAllLines(listFile).Where(l => l.Length > 0).Select(l => l.Trim().ToLowerInvariant()).ToHashSet();
string GamePath(string key)
{
    // SquadGame/Content/X/Y.uasset -> /game/x/y ; SquadGame/Plugins/P/Content/X/Y.uasset -> /p/x/y
    var k = key[..key.LastIndexOf('.')].ToLowerInvariant();
    const string content = "squadgame/content/";
    if (k.StartsWith(content)) return "/game/" + k[content.Length..];
    var m = Regex.Match(k, @"^squadgame/plugins/(?:.*/)?([^/]+)/content/(.*)$");
    return m.Success ? "/" + m.Groups[1].Value + "/" + m.Groups[2].Value : k;
}
var selected = provider.Files.Keys
    .Where(k => k.EndsWith(".uasset", StringComparison.OrdinalIgnoreCase) || k.EndsWith(".umap", StringComparison.OrdinalIgnoreCase))
    .Where(k => pattern is null || pattern.IsMatch(k))
    .Where(k => wanted is null || wanted.Contains(GamePath(k)))
    .OrderBy(k => k, StringComparer.Ordinal).ToList();

if (mode == "files")
{
    File.WriteAllLines(outPath, provider.Files.Keys.OrderBy(k => k, StringComparer.Ordinal));
    return 0;
}

Directory.CreateDirectory(outPath);
var report = new StringBuilder();
int ok = 0, failed = 0;
foreach (var key in selected)
{
    try
    {
        var pkg = provider.LoadPackage(key);
        var rel = key[..key.LastIndexOf('.')];
        if (mode == "json")
        {
            var path = Path.Combine(outPath, rel + ".json");
            if (File.Exists(path) && new FileInfo(path).Length > 0) continue;
            Directory.CreateDirectory(Path.GetDirectoryName(path)!);
            File.WriteAllText(path, JsonConvert.SerializeObject(pkg.GetExports(), settings));
            ok++;
        }
        else if (mode == "tex")
        {
            foreach (var export in pkg.GetExports())
            {
                if (export is not UTexture2D tex) continue;
                var decoded = tex.Decode();
                if (decoded is null) { report.AppendLine($"{key}\tNODECODE"); failed++; continue; }
                var bgra = decoded.Data;
                var rgba = new byte[decoded.Width * decoded.Height * 4];
                var fmt = decoded.PixelFormat;
                if (fmt == EPixelFormat.PF_B8G8R8A8)
                    for (int i = 0; i < rgba.Length; i += 4) { rgba[i] = bgra[i + 2]; rgba[i + 1] = bgra[i + 1]; rgba[i + 2] = bgra[i]; rgba[i + 3] = bgra[i + 3]; }
                else if (fmt == EPixelFormat.PF_R8G8B8A8) Array.Copy(bgra, rgba, rgba.Length);
                else throw new Exception($"unexpected decoded format {fmt}");
                var path = Path.Combine(outPath, rel + ".png");
                Directory.CreateDirectory(Path.GetDirectoryName(path)!);
                using (var image = Image.LoadPixelData<Rgba32>(rgba, decoded.Width, decoded.Height))
                    image.SaveAsPng(path);
                var sha = Convert.ToHexString(SHA256.HashData(rgba)).ToLowerInvariant();
                report.AppendLine($"{key}\t{decoded.Width}\t{decoded.Height}\t{tex.Format}\t{sha}");
                ok++;
            }
        }
    }
    catch (Exception e)
    {
        failed++;
        report.AppendLine($"{key}\tERROR\t{e.GetType().Name}: {e.Message.Replace('\n', ' ')}");
    }
}
File.WriteAllText(Path.Combine(outPath, "_report.tsv"), report.ToString());
Console.Error.WriteLine($"ok={ok} failed={failed}");
return 0;
