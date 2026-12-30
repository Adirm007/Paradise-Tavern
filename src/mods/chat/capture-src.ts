/**
 * C# source for the Windows 10 (20348+) / Windows 11 WASAPI Process Loopback rolling ring-buffer daemon.
 * Compiled on-demand with Windows' built-in .NET Framework 4 csc.exe (zero third-party dependencies).
 *
 * Protocol (UTF-8 lines over stdin/stdout):
 *   argv: <rootPid> <ringSeconds>
 *   stdout ready: {"ready":true,"sampleRate":16000,"channels":1,"ringSeconds":25}
 *   stdin "reset"                    -> clears ring buffer (e.g. on track change)
 *   stdin "snap <outPath> [minSec]"  -> writes latest non-empty ring audio as 16kHz mono 16-bit WAV
 *   stdin "quit"                     -> stops capture cleanly and exits
 */
export const CAPTURE_CS = String.raw`
using System;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

namespace ParadiseLoopback {
    [ComImport, Guid("94ea2b94-e9cc-49e0-c0ff-ee64ca8f5b90"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAgileObject {}

    [ComImport, Guid("72A22D78-CDE4-431D-B8CC-843A71199B6D"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IActivateAudioInterfaceAsyncOperation {
        [PreserveSig]
        int GetActivateResult(out int activateResult, out IntPtr activatedInterface);
    }

    [ComImport, Guid("41D949AB-9862-444A-80F6-C261334DA5EB"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IActivateAudioInterfaceCompletionHandler {
        [PreserveSig]
        int ActivateCompleted(IActivateAudioInterfaceAsyncOperation activateOperation);
    }

    [ComImport, Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioClient {
        [PreserveSig] int Initialize(int ShareMode, uint StreamFlags, long hnsBufferDuration, long hnsPeriodicity, IntPtr pFormat, IntPtr AudioSessionGuid);
        [PreserveSig] int GetBufferSize(out uint pNumBufferFrames);
        [PreserveSig] int GetStreamLatency(out long phnsLatency);
        [PreserveSig] int GetCurrentPadding(out uint pNumPaddingFrames);
        [PreserveSig] int IsFormatSupported(int ShareMode, IntPtr pFormat, out IntPtr ppClosestMatch);
        [PreserveSig] int GetMixFormat(out IntPtr ppDeviceFormat);
        [PreserveSig] int GetDevicePeriod(out long phnsDefaultDevicePeriod, out long phnsMinimumDevicePeriod);
        [PreserveSig] int Start();
        [PreserveSig] int Stop();
        [PreserveSig] int Reset();
        [PreserveSig] int SetEventHandle(IntPtr eventHandle);
        [PreserveSig] int GetService(ref Guid riid, out IntPtr ppv);
    }

    [ComImport, Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    interface IAudioCaptureClient {
        [PreserveSig] int GetBuffer(out IntPtr ppData, out uint pNumFramesToRead, out uint pdwFlags, out ulong pu64DevicePosition, out ulong pu64QPCPosition);
        [PreserveSig] int ReleaseBuffer(uint NumFramesRead);
        [PreserveSig] int GetNextPacketSize(out uint pNumFramesInNextPacket);
    }

    [StructLayout(LayoutKind.Sequential)]
    struct WAVEFORMATEX {
        public ushort wFormatTag;
        public ushort nChannels;
        public uint nSamplesPerSec;
        public uint nAvgBytesPerSec;
        public ushort nBlockAlign;
        public ushort wBitsPerSample;
        public ushort cbSize;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct AUDIOCLIENT_ACTIVATION_PARAMS {
        public int ActivationType;
        public uint TargetProcessId;
        public int ProcessLoopbackMode;
    }

    class Handler : IActivateAudioInterfaceCompletionHandler, IAgileObject {
        public ManualResetEventSlim Done = new ManualResetEventSlim(false);
        public int ResultHr;
        public IntPtr ClientPtr = IntPtr.Zero;
        public int ActivateCompleted(IActivateAudioInterfaceAsyncOperation op) {
            try {
                IntPtr ptr;
                int hr = op.GetActivateResult(out ResultHr, out ptr);
                if (hr == 0 && ResultHr == 0) ClientPtr = ptr;
                else if (hr != 0) ResultHr = hr;
            } catch (Exception ex) {
                ResultHr = ex.HResult;
            } finally {
                Done.Set();
            }
            return 0;
        }
    }

    class RingBuffer {
        private readonly byte[] buf;
        private int writePos;
        private int filled;
        private readonly object sync = new object();

        public RingBuffer(int capacityBytes) {
            buf = new byte[capacityBytes];
        }

        public void Reset() {
            lock (sync) { writePos = 0; filled = 0; }
        }

        public int FilledBytes {
            get { lock (sync) return filled; }
        }

        public void Write(byte[] data, int offset, int count) {
            if (count <= 0) return;
            lock (sync) {
                if (count >= buf.Length) {
                    Buffer.BlockCopy(data, offset + count - buf.Length, buf, 0, buf.Length);
                    writePos = 0;
                    filled = buf.Length;
                    return;
                }
                int first = Math.Min(count, buf.Length - writePos);
                Buffer.BlockCopy(data, offset, buf, writePos, first);
                int rem = count - first;
                if (rem > 0) Buffer.BlockCopy(data, offset + first, buf, 0, rem);
                writePos = (writePos + count) % buf.Length;
                filled = Math.Min(buf.Length, filled + count);
            }
        }

        public byte[] Snapshot() {
            lock (sync) {
                byte[] outBuf = new byte[filled];
                if (filled == 0) return outBuf;
                int start = (writePos - filled + buf.Length) % buf.Length;
                int first = Math.Min(filled, buf.Length - start);
                Buffer.BlockCopy(buf, start, outBuf, 0, first);
                int rem = filled - first;
                if (rem > 0) Buffer.BlockCopy(buf, 0, outBuf, first, rem);
                return outBuf;
            }
        }
    }

    class Program {
        [DllImport("mmdevapi.dll", CharSet = CharSet.Unicode)]
        static extern int ActivateAudioInterfaceAsync(string deviceInterfacePath, ref Guid riid, IntPtr activationParams, IActivateAudioInterfaceCompletionHandler completionHandler, out IActivateAudioInterfaceAsyncOperation activationOperation);

        static string JsonEscape(string s) {
            if (s == null) return "";
            var sb = new StringBuilder(s.Length + 8);
            foreach (char c in s) {
                if (c == '\\') sb.Append("\\\\");
                else if (c == '"') sb.Append("\\\"");
                else if (c == '\n') sb.Append("\\n");
                else if (c == '\r') sb.Append("\\r");
                else sb.Append(c);
            }
            return sb.ToString();
        }

        static void WriteJson(string json) {
            Console.Out.WriteLine(json);
            Console.Out.Flush();
        }

        static byte[] DownsampleTo16kMono(byte[] src, uint srcRate, ushort srcChannels) {
            if (srcRate == 16000 && srcChannels == 1) return src;
            int srcBlock = srcChannels * 2;
            int srcFrames = src.Length / srcBlock;
            if (srcFrames <= 0) return new byte[0];
            double ratio = srcRate / 16000.0;
            int dstFrames = (int)(srcFrames / ratio);
            byte[] dst = new byte[dstFrames * 2];
            for (int i = 0; i < dstFrames; i++) {
                int sf = (int)(i * ratio);
                if (sf >= srcFrames) sf = srcFrames - 1;
                int sum = 0;
                int baseOff = sf * srcBlock;
                for (int ch = 0; ch < srcChannels; ch++) {
                    int off = baseOff + ch * 2;
                    sum += (short)(src[off] | (src[off + 1] << 8));
                }
                short mono = (short)(sum / srcChannels);
                dst[i * 2] = (byte)(mono & 0xff);
                dst[i * 2 + 1] = (byte)((mono >> 8) & 0xff);
            }
            return dst;
        }

        static void WriteWav(string outPath, byte[] pcm16kMono) {
            string dir = Path.GetDirectoryName(outPath);
            if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
            string tmp = outPath + ".tmp";
            using (var fs = File.Create(tmp))
            using (var bw = new BinaryWriter(fs)) {
                bw.Write(Encoding.ASCII.GetBytes("RIFF"));
                bw.Write(36 + pcm16kMono.Length);
                bw.Write(Encoding.ASCII.GetBytes("WAVE"));
                bw.Write(Encoding.ASCII.GetBytes("fmt "));
                bw.Write(16);
                bw.Write((ushort)1);
                bw.Write((ushort)1);
                bw.Write((uint)16000);
                bw.Write((uint)32000);
                bw.Write((ushort)2);
                bw.Write((ushort)16);
                bw.Write(Encoding.ASCII.GetBytes("data"));
                bw.Write(pcm16kMono.Length);
                bw.Write(pcm16kMono);
            }
            if (File.Exists(outPath)) File.Delete(outPath);
            File.Move(tmp, outPath);
        }

        [MTAThread]
        static int Main(string[] args) {
            Console.InputEncoding = new UTF8Encoding(false);
            Console.OutputEncoding = new UTF8Encoding(false);
            try {
                return Run(args);
            } catch (Exception ex) {
                WriteJson("{\"ok\":false,\"error\":\"" + JsonEscape(ex.GetType().Name + ": " + ex.Message) + "\"}");
                return 1;
            }
        }

        static int Run(string[] args) {
            if (args.Length < 1) {
                WriteJson("{\"ok\":false,\"error\":\"missing pid\"}");
                return 2;
            }
            uint pid = uint.Parse(args[0], CultureInfo.InvariantCulture);
            int ringSec = args.Length >= 2 ? Math.Max(5, Math.Min(60, int.Parse(args[1], CultureInfo.InvariantCulture))) : 25;

            var actParams = new AUDIOCLIENT_ACTIVATION_PARAMS {
                ActivationType = 1,
                TargetProcessId = pid,
                ProcessLoopbackMode = 0
            };
            IntPtr pParams = Marshal.AllocHGlobal(12);
            IntPtr pPv = Marshal.AllocHGlobal(24);
            IAudioClient client = null;
            IAudioCaptureClient cap = null;
            try {
                Marshal.StructureToPtr(actParams, pParams, false);
                for (int i = 0; i < 24; i++) Marshal.WriteByte(pPv, i, 0);
                Marshal.WriteInt16(pPv, 0, 65);
                Marshal.WriteInt32(pPv, 8, 12);
                Marshal.WriteIntPtr(pPv, 16, pParams);

                var iidClient = new Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2");
                var handler = new Handler();
                IActivateAudioInterfaceAsyncOperation op;
                int hr = ActivateAudioInterfaceAsync("VAD\\Process_Loopback", ref iidClient, pPv, handler, out op);
                if (hr != 0) {
                    WriteJson("{\"ok\":false,\"unsupported\":true,\"error\":\"ActivateAudioInterfaceAsync 0x" + hr.ToString("X8") + "\"}");
                    return 1;
                }
                if (!handler.Done.Wait(5000) || handler.ResultHr != 0 || handler.ClientPtr == IntPtr.Zero) {
                    WriteJson("{\"ok\":false,\"unsupported\":true,\"error\":\"ActivateCompleted 0x" + handler.ResultHr.ToString("X8") + "\"}");
                    return 1;
                }
                client = (IAudioClient)Marshal.GetObjectForIUnknown(handler.ClientPtr);
                Marshal.Release(handler.ClientPtr);

                const uint AUDCLNT_STREAMFLAGS_LOOPBACK = 0x00020000;
                const uint AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM = 0x80000000;
                const uint AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY = 0x08000000;
                const uint AUDCLNT_BUFFERFLAGS_SILENT = 0x2;

                uint sampleRate = 16000;
                ushort channels = 1;
                ushort bits = 16;
                var fmt = new WAVEFORMATEX {
                    wFormatTag = 1, nChannels = channels, nSamplesPerSec = sampleRate, wBitsPerSample = bits,
                    nBlockAlign = (ushort)(channels * bits / 8),
                    nAvgBytesPerSec = sampleRate * (uint)(channels * bits / 8), cbSize = 0
                };
                IntPtr pFmt = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(WAVEFORMATEX)));
                Marshal.StructureToPtr(fmt, pFmt, false);
                try {
                    hr = client.Initialize(0, AUDCLNT_STREAMFLAGS_LOOPBACK | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY, 2000000, 0, pFmt, IntPtr.Zero);
                    if (hr != 0) {
                        sampleRate = 44100; channels = 2;
                        fmt.nChannels = channels; fmt.nSamplesPerSec = sampleRate;
                        fmt.nBlockAlign = (ushort)(channels * bits / 8);
                        fmt.nAvgBytesPerSec = sampleRate * fmt.nBlockAlign;
                        Marshal.StructureToPtr(fmt, pFmt, false);
                        hr = client.Initialize(0, AUDCLNT_STREAMFLAGS_LOOPBACK, 2000000, 0, pFmt, IntPtr.Zero);
                        if (hr != 0) {
                            WriteJson("{\"ok\":false,\"error\":\"Initialize 0x" + hr.ToString("X8") + "\"}");
                            return 1;
                        }
                    }
                } finally { Marshal.FreeHGlobal(pFmt); }

                var iidCapture = new Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317");
                IntPtr capPtr;
                hr = client.GetService(ref iidCapture, out capPtr);
                if (hr != 0) {
                    WriteJson("{\"ok\":false,\"error\":\"GetService 0x" + hr.ToString("X8") + "\"}");
                    return 1;
                }
                cap = (IAudioCaptureClient)Marshal.GetObjectForIUnknown(capPtr);
                Marshal.Release(capPtr);

                hr = client.Start();
                if (hr != 0) {
                    WriteJson("{\"ok\":false,\"error\":\"Start 0x" + hr.ToString("X8") + "\"}");
                    return 1;
                }

                int bytesPerSec = (int)(sampleRate * fmt.nBlockAlign);
                var ring = new RingBuffer(bytesPerSec * ringSec);
                var running = true;
                int nonSilentPackets = 0;

                var captureThread = new Thread(() => {
                    byte[] zero = new byte[0];
                    while (Volatile.Read(ref running)) {
                        uint packet = 0;
                        int ghr = cap.GetNextPacketSize(out packet);
                        if (ghr != 0) { Thread.Sleep(40); continue; }
                        if (packet == 0) { Thread.Sleep(15); continue; }
                        while (packet > 0 && Volatile.Read(ref running)) {
                            IntPtr pData; uint frames; uint flags; ulong devPos; ulong qpc;
                            ghr = cap.GetBuffer(out pData, out frames, out flags, out devPos, out qpc);
                            if (ghr != 0) break;
                            int bytes = (int)(frames * fmt.nBlockAlign);
                            if (bytes > 0) {
                                if ((flags & AUDCLNT_BUFFERFLAGS_SILENT) == 0 && pData != IntPtr.Zero) {
                                    byte[] chunk = new byte[bytes];
                                    Marshal.Copy(pData, chunk, 0, bytes);
                                    ring.Write(chunk, 0, bytes);
                                    Interlocked.Increment(ref nonSilentPackets);
                                } else {
                                    if (zero.Length < bytes) zero = new byte[bytes];
                                    ring.Write(zero, 0, bytes);
                                }
                            }
                            cap.ReleaseBuffer(frames);
                            cap.GetNextPacketSize(out packet);
                        }
                    }
                }) { IsBackground = true };
                captureThread.Start();

                WriteJson("{\"ready\":true,\"sampleRate\":" + sampleRate + ",\"channels\":" + channels + ",\"ringSeconds\":" + ringSec + "}");

                string line;
                while ((line = Console.In.ReadLine()) != null) {
                    line = line.Trim();
                    if (line.Length == 0) continue;
                    if (line == "quit") break;
                    if (line == "reset") {
                        ring.Reset();
                        Interlocked.Exchange(ref nonSilentPackets, 0);
                        WriteJson("{\"ok\":true,\"reset\":true}");
                        continue;
                    }
                    if (line == "stat") {
                        double sec = (double)ring.FilledBytes / bytesPerSec;
                        WriteJson("{\"ok\":true,\"seconds\":" + sec.ToString("F2", CultureInfo.InvariantCulture)
                            + ",\"active\":" + (Volatile.Read(ref nonSilentPackets) > 0 ? "true" : "false") + "}");
                        continue;
                    }
                    if (line.StartsWith("snap ")) {
                        string rest = line.Substring(5).Trim();
                        double minSec = 0;
                        string outPath = rest;
                        int tab = rest.LastIndexOf('\t');
                        if (tab > 0) {
                            outPath = rest.Substring(0, tab).Trim();
                            double.TryParse(rest.Substring(tab + 1).Trim(), NumberStyles.Float, CultureInfo.InvariantCulture, out minSec);
                        }
                        if (minSec > 0) {
                            int needBytes = Math.Min(bytesPerSec * ringSec, (int)(bytesPerSec * minSec));
                            var waitStart = DateTime.UtcNow;
                            while (ring.FilledBytes < needBytes && (DateTime.UtcNow - waitStart).TotalSeconds < Math.Min(minSec + 1.0, 6.0)) {
                                Thread.Sleep(80);
                            }
                        }
                        byte[] raw = ring.Snapshot();
                        byte[] pcm = DownsampleTo16kMono(raw, sampleRate, channels);
                        double sumSq = 0;
                        int samples = pcm.Length / 2;
                        int activeSamples = 0;
                        for (int i = 0; i + 1 < pcm.Length; i += 2) {
                            short s = (short)(pcm[i] | (pcm[i + 1] << 8));
                            double v = s / 32768.0;
                            sumSq += v * v;
                            if (Math.Abs(v) > 0.002) activeSamples++;
                        }
                        double rms = samples > 0 ? Math.Sqrt(sumSq / samples) : 0;
                        double sec = samples / 16000.0;
                        double activeSec = activeSamples / 16000.0;
                        if (pcm.Length > 0 && rms >= 0.0008 && activeSec >= 0.4) {
                            WriteWav(outPath, pcm);
                            WriteJson("{\"ok\":true,\"path\":\"" + JsonEscape(outPath)
                                + "\",\"bytes\":" + (pcm.Length + 44)
                                + ",\"seconds\":" + sec.ToString("F2", CultureInfo.InvariantCulture)
                                + ",\"activeSeconds\":" + activeSec.ToString("F2", CultureInfo.InvariantCulture)
                                + ",\"rms\":" + rms.ToString("F5", CultureInfo.InvariantCulture) + "}");
                        } else {
                            WriteJson("{\"ok\":true,\"silent\":true,\"bytes\":0"
                                + ",\"seconds\":" + sec.ToString("F2", CultureInfo.InvariantCulture)
                                + ",\"activeSeconds\":" + activeSec.ToString("F2", CultureInfo.InvariantCulture)
                                + ",\"rms\":" + rms.ToString("F5", CultureInfo.InvariantCulture) + "}");
                        }
                        continue;
                    }
                    WriteJson("{\"ok\":false,\"error\":\"unknown command\"}");
                }

                Volatile.Write(ref running, false);
                captureThread.Join(1000);
                client.Stop();
                return 0;
            } finally {
                Marshal.FreeHGlobal(pPv);
                Marshal.FreeHGlobal(pParams);
            }
        }
    }
}
`;
