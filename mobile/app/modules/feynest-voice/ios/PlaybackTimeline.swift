import Foundation

/// What has been queued on the player, where each piece sits on the player's
/// clock, and so how much of it a person has heard. Plain arithmetic on 24 kHz
/// frames: no audio objects, no threads.
///
/// The reply comes from the network faster than it's spoken and sometimes with
/// gaps, so neither "frames queued" nor "time since it started" is the answer.
struct PlaybackTimeline {
  struct Segment {
    var start: Int64
    let samples: [Float]
    let reply: Int
    var end: Int64 { start + Int64(samples.count) }
  }

  private(set) var segments: [Segment] = []
  private var reply = 0
  /// Frames of the current reply in segments that are over and gone.
  private var finished: Int64 = 0

  /// Everything queued has been played by `clock`.
  func isIdle(at clock: Int64) -> Bool {
    guard let last = segments.last else { return true }
    return clock >= last.end
  }

  /// What comes next belongs to a new reply.
  mutating func beginReply() {
    reply += 1
    finished = 0
  }

  /// `clock` is the player's own time now. After a gap a piece starts now, not where the last one ended.
  mutating func append(_ samples: [Float], clock: Int64) {
    guard !samples.isEmpty else { return }
    segments.append(Segment(start: max(clock, segments.last?.end ?? clock), samples: samples, reply: reply))
  }

  /// Frames of the current reply that have come out by `clock`.
  func heard(at clock: Int64) -> Int64 {
    segments.reduce(finished) { sum, s in
      s.reply == reply ? sum + min(max(clock - s.start, 0), Int64(s.samples.count)) : sum
    }
  }

  /// Forgets pieces that are over.
  mutating func prune(at clock: Int64) {
    while let first = segments.first, first.end <= clock {
      if first.reply == reply { finished += Int64(first.samples.count) }
      segments.removeFirst()
    }
  }

  /// Up to `frames` samples being heard at `clock`, for the level meter.
  func window(at clock: Int64, frames: Int) -> ArraySlice<Float> {
    guard let s = segments.first(where: { $0.start <= clock && clock < $0.end }) else { return [] }
    let from = Int(clock - s.start)
    return s.samples[from..<min(from + frames, s.samples.count)]
  }

  /// Moves what hasn't been heard onto a new player whose clock starts at zero, and returns it to be queued again.
  mutating func rebase(at clock: Int64) -> [[Float]] {
    prune(at: clock)
    let left = segments
    segments = []
    var next: Int64 = 0
    for s in left {
      let gone = Int(min(max(clock - s.start, 0), Int64(s.samples.count)))
      if s.reply == reply { finished += Int64(gone) }
      let rest = Array(s.samples[gone...])
      guard !rest.isEmpty else { continue }
      segments.append(Segment(start: next, samples: rest, reply: s.reply))
      next += Int64(rest.count)
    }
    return segments.map(\.samples)
  }

  mutating func clear() {
    segments = []
    finished = 0
  }
}
