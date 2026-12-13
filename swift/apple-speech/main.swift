// apple-speech: dictation through Apple Speech (SpeechAnalyzer, macOS 26+),
// on this Mac only. The desktop app records the take and hands its WAV here;
// one JSON line comes back on stdout. Built by tool/build_apple_speech.sh.
//
//   apple-speech status [--locale en-US]            {"available":true,"installed":true,"locale":"en_US"}
//   apple-speech install [--locale en-US]           {"installed":true} once the locale's model is on disk
//   apple-speech transcribe <take.wav> [--locale ..] {"text":"..."}
//
// A failure is {"error":"..."} with a non-zero exit.
import AVFAudio
import Foundation
import Speech

func emit(_ object: [String: Any], code: Int32 = 0) -> Never {
  let data = (try? JSONSerialization.data(withJSONObject: object)) ?? Data("{}".utf8)
  FileHandle.standardOutput.write(data)
  FileHandle.standardOutput.write(Data("\n".utf8))
  exit(code)
}

func fail(_ message: String) -> Never { emit(["error": message], code: 1) }

var args = Array(CommandLine.arguments.dropFirst())
var asked = Locale.current
if let at = args.firstIndex(of: "--locale") {
  guard at + 1 < args.count else { fail("--locale needs a value") }
  asked = Locale(identifier: args[at + 1])
  args.removeSubrange(at...(at + 1))
}
guard let command = args.first else { fail("usage: apple-speech status|install|transcribe <wav> [--locale id]") }

/// SpeechTranscriber over DictationTranscriber: it punctuates and capitalises
/// sentences, where the dictation model ran them together. Final results only:
/// the take is already over when it arrives.
@available(macOS 26, *)
func transcriber(_ locale: Locale) -> SpeechTranscriber {
  SpeechTranscriber(locale: locale, preset: .transcription)
}

/// The asked locale, else US English, as the transcriber supports it.
@available(macOS 26, *)
func supported() async -> Locale? {
  if let match = await SpeechTranscriber.supportedLocale(equivalentTo: asked) { return match }
  return await SpeechTranscriber.supportedLocale(equivalentTo: Locale(identifier: "en-US"))
}

@available(macOS 26, *)
func run() async {
  guard SpeechTranscriber.isAvailable else {
    if command == "status" { emit(["available": false, "installed": false, "reason": "Apple Speech is not available on this Mac."]) }
    fail("Apple Speech is not available on this Mac.")
  }
  guard let locale = await supported() else {
    let reason = "Apple Speech supports no language matching \(asked.identifier) on this Mac."
    if command == "status" { emit(["available": false, "installed": false, "reason": reason]) }
    fail(reason)
  }
  let module = transcriber(locale)
  switch command {
  case "status":
    let status = await AssetInventory.status(forModules: [module])
    emit(["available": status != .unsupported, "installed": status == .installed, "locale": locale.identifier])
  case "install":
    do {
      if let request = try await AssetInventory.assetInstallationRequest(supporting: [module]) { try await request.downloadAndInstall() }
      emit(["installed": true])
    } catch {
      fail("Could not download the Apple Speech model for \(locale.identifier): \(error.localizedDescription)")
    }
  case "transcribe":
    guard args.count >= 2 else { fail("transcribe needs a WAV file") }
    do {
      if await AssetInventory.status(forModules: [module]) != .installed {
        if let request = try await AssetInventory.assetInstallationRequest(supporting: [module]) { try await request.downloadAndInstall() }
      }
      let file = try AVAudioFile(forReading: URL(fileURLWithPath: args[1]))
      let collect = Task {
        var parts: [String] = []
        for try await result in module.results { parts.append(String(result.text.characters)) }
        return parts
      }
      // Kept alive until the results end; finishAfterFile ends them.
      let analyzer = try await SpeechAnalyzer(inputAudioFile: file, modules: [module], finishAfterFile: true)
      let parts = try await collect.value
      let text = parts.joined(separator: " ").split(whereSeparator: \.isWhitespace).joined(separator: " ")
      withExtendedLifetime(analyzer) {}
      emit(["text": text])
    } catch {
      fail("Apple Speech could not transcribe: \(error.localizedDescription)")
    }
  default:
    fail("unknown command \(command)")
  }
}

if #available(macOS 26, *) {
  Task { await run() }
  dispatchMain()
} else {
  if command == "status" { emit(["available": false, "installed": false, "reason": "Apple Speech needs macOS 26 or later."]) }
  fail("Apple Speech needs macOS 26 or later.")
}
