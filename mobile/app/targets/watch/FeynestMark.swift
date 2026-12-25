import SwiftUI

/// Normalized split-square silhouette, shared by all three native targets.
struct FeynestMarkShape:Shape {
 func path(in rect:CGRect)->Path {
  let side=min(rect.width,rect.height),x=rect.midX-side/2,y=rect.midY-side/2
  let t=CGAffineTransform(a:side,b:0,c:0,d:side,tx:x,ty:y)
  var p=Path()
  p.move(to:CGPoint(x:0.12,y:0.02));p.addLine(to:CGPoint(x:0.84,y:0.02));p.addQuadCurve(to:CGPoint(x:0.91,y:0.16),control:CGPoint(x:1.0,y:0.02));p.addLine(to:CGPoint(x:0.15,y:0.87));p.addQuadCurve(to:CGPoint(x:0.02,y:0.80),control:CGPoint(x:0.02,y:0.99));p.addLine(to:CGPoint(x:0.02,y:0.15));p.addQuadCurve(to:CGPoint(x:0.12,y:0.02),control:CGPoint(x:0.02,y:0.02));p.closeSubpath()
  p.move(to:CGPoint(x:0.90,y:0.40));p.addQuadCurve(to:CGPoint(x:0.98,y:0.45),control:CGPoint(x:0.98,y:0.34));p.addLine(to:CGPoint(x:0.98,y:0.86));p.addQuadCurve(to:CGPoint(x:0.87,y:0.98),control:CGPoint(x:0.98,y:0.98));p.addLine(to:CGPoint(x:0.49,y:0.98));p.addQuadCurve(to:CGPoint(x:0.43,y:0.90),control:CGPoint(x:0.39,y:0.98));p.addQuadCurve(to:CGPoint(x:0.57,y:0.69),control:CGPoint(x:0.45,y:0.79));p.addLine(to:CGPoint(x:0.90,y:0.40));p.closeSubpath()
  return p.applying(t)
 }
}

/// Crisp quiet-surface badge for Live Activities and Smart Stack cards (no blurry neon glow).
struct FeynestBadge:View {
 var urgent:Bool = false
 var size:CGFloat = 28
 private static let amber = Color(red:1,green:159/255,blue:10/255)
 var body:some View {
  let radius=size*0.28
  let mark=urgent ? Self.amber : Color.white
  let fill=urgent ? Self.amber.opacity(0.18) : Color.white.opacity(0.11)
  let stroke=urgent ? Self.amber.opacity(0.36) : Color.white.opacity(0.16)
  ZStack {
   RoundedRectangle(cornerRadius:radius,style:.continuous).fill(fill)
   RoundedRectangle(cornerRadius:radius,style:.continuous).strokeBorder(stroke,lineWidth:0.75)
   FeynestMarkShape().fill(mark).frame(width:size*0.52,height:size*0.52)
  }.frame(width:size,height:size)
 }
}

struct FeynestMedallion:View {
 var tint:Color = .white
 var body:some View {FeynestBadge(urgent:tint != .white && tint != .cyan,size:30)}
}
