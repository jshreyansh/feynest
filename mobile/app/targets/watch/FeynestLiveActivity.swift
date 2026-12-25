#if os(iOS)
import SwiftUI
import WidgetKit
import ActivityKit

private enum RadarPalette {
 static let amber = Color(red:1,green:159/255,blue:10/255)
 static let activeDot = Color(red:132/255,green:214/255,blue:1)
 static let obsidianTint = Color(red:0.08,green:0.09,blue:0.11).opacity(0.90)
 static let urgentTint = Color(red:0.13,green:0.09,blue:0.06).opacity(0.92)
}

private struct RadarStatusPill:View {
 var state:FeynestRadarAttributes.ContentState
 private var urgent:Bool {state.needsYou>0}
 var body:some View {
  HStack(spacing:5){
   Circle().fill(urgent ? RadarPalette.amber : RadarPalette.activeDot).frame(width:6,height:6)
   Text(urgent ? "\(state.needsYou) need you" : "\(state.working) active")
    .font(.caption2.weight(.semibold))
    .monospacedDigit()
    .foregroundStyle(urgent ? RadarPalette.amber : Color.white.opacity(0.90))
  }
  .padding(.horizontal,9)
  .padding(.vertical,4)
  .background(urgent ? RadarPalette.amber.opacity(0.16) : Color.white.opacity(0.10),in:Capsule())
  .overlay(Capsule().strokeBorder(urgent ? RadarPalette.amber.opacity(0.32) : Color.white.opacity(0.14),lineWidth:0.5))
 }
}

struct RadarActivityCard:View {
 @Environment(\.activityFamily) private var family
 var state:FeynestRadarAttributes.ContentState
 private var urgent:Bool {state.needsYou>0}
 private var headline:String {
  if urgent {
   if let agent=state.agentName,!agent.isEmpty {return "\(agent) needs you"}
   return state.needsYou == 1 ? "Needs your input" : "\(state.needsYou) need your input"
  }
  if let agent=state.agentName,!agent.isEmpty {return agent}
  return state.working == 1 ? "1 agent working" : "\(state.working) agents working"
 }
 private var watchSubtitle:String {
  let clean=state.summary.trimmingCharacters(in:.whitespacesAndNewlines)
  if let agent=state.agentName,!agent.isEmpty,!clean.isEmpty,!clean.lowercased().hasPrefix(agent.lowercased()) {
   return "\(agent) · \(clean)"
  }
  return clean.isEmpty ? (urgent ? "Waiting for your reply" : "Active on your Mac") : clean
 }
 var body:some View {
  Group {
   if family == .small {
    // Apple Watch Smart Stack card: quiet obsidian platter, crisp logo badge, zero neon wash.
    HStack(spacing:10){
     FeynestBadge(urgent:urgent,size:30)
     VStack(alignment:.leading,spacing:2){
      HStack(spacing:4){
       Text(urgent ? "\(state.needsYou) need you" : "\(state.working) active")
        .font(.subheadline.weight(.semibold))
        .monospacedDigit()
        .foregroundStyle(urgent ? RadarPalette.amber : .white)
        .lineLimit(1)
       Spacer(minLength:4)
       if let desk=state.workdeskName,!desk.isEmpty {
        Text(desk)
         .font(.caption2)
         .foregroundStyle(Color.white.opacity(0.50))
         .lineLimit(1)
       }
      }
      Text(watchSubtitle)
       .font(.caption2)
       .foregroundStyle(Color.white.opacity(0.72))
       .lineLimit(1)
     }
    }
    .padding(.horizontal,10)
    .padding(.vertical,8)
    .frame(maxWidth:.infinity,alignment:.leading)
   } else {
    // iPhone Lock Screen banner: refined Apple-native Quiet Surface hierarchy.
    VStack(alignment:.leading,spacing:9){
     HStack(spacing:7){
      FeynestBadge(urgent:urgent,size:22)
      HStack(spacing:4){
       Text("Feynest").font(.caption.weight(.semibold)).foregroundStyle(Color.white.opacity(0.92))
       if let desk=state.workdeskName,!desk.isEmpty {
        Text("· \(desk)").font(.caption).foregroundStyle(Color.white.opacity(0.50)).lineLimit(1)
       }
      }
      Spacer(minLength:8)
      RadarStatusPill(state:state)
     }
     VStack(alignment:.leading,spacing:2){
      Text(headline)
       .font(.subheadline.weight(.semibold))
       .foregroundStyle(.white)
       .lineLimit(1)
      Text(state.summary)
       .font(.caption)
       .foregroundStyle(Color.white.opacity(0.68))
       .lineLimit(2)
     }
    }
    .padding(.horizontal,16)
    .padding(.vertical,13)
    .frame(maxWidth:.infinity,alignment:.leading)
   }
  }
  .widgetURL(URL(string:"feynest-watch://radar"))
 }
}

@main
struct FeynestLiveActivity:Widget {
 var body:some WidgetConfiguration {
  ActivityConfiguration(for:FeynestRadarAttributes.self){context in
   RadarActivityCard(state:context.state)
    .activityBackgroundTint(context.state.needsYou>0 ? RadarPalette.urgentTint : RadarPalette.obsidianTint)
    .activitySystemActionForegroundColor(.white)
  } dynamicIsland: {context in
   let urgent=context.state.needsYou>0
   let count=urgent ? context.state.needsYou : context.state.working
   return DynamicIsland {
    DynamicIslandExpandedRegion(.leading){
     HStack(spacing:6){
      FeynestBadge(urgent:urgent,size:24)
      VStack(alignment:.leading,spacing:0){
       Text("Feynest").font(.caption.weight(.semibold)).foregroundStyle(.white)
       if let desk=context.state.workdeskName,!desk.isEmpty {
        Text(desk).font(.caption2).foregroundStyle(Color.white.opacity(0.55)).lineLimit(1)
       }
      }
     }
    }
    DynamicIslandExpandedRegion(.trailing){
     RadarStatusPill(state:context.state)
    }
    DynamicIslandExpandedRegion(.bottom){
     VStack(alignment:.leading,spacing:2){
      if let agent=context.state.agentName,!agent.isEmpty {
       Text(urgent ? "\(agent) needs you" : agent).font(.caption.weight(.semibold)).foregroundStyle(.white).lineLimit(1)
      }
      Text(context.state.summary).font(.caption).foregroundStyle(Color.white.opacity(0.74)).lineLimit(2)
     }.frame(maxWidth:.infinity,alignment:.leading).padding(.top,4)
    }
   } compactLeading: {
    FeynestMarkShape().fill(urgent ? RadarPalette.amber : .white).frame(width:13,height:13).padding(.leading,2)
   } compactTrailing: {
    Text("\(count)").font(.caption2.weight(.semibold)).monospacedDigit().foregroundStyle(urgent ? RadarPalette.amber : .white).padding(.trailing,2)
   } minimal: {
    FeynestMarkShape().fill(urgent ? RadarPalette.amber : .white).frame(width:13,height:13)
   }
   .keylineTint(urgent ? RadarPalette.amber : Color.white.opacity(0.32))
   .widgetURL(URL(string:"feynest-watch://radar"))
  }
  .supplementalActivityFamilies([.small])
 }
}
#endif
