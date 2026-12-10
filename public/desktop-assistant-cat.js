import { catArm, catBodyTransform, catKeyboard, catKeySlot, catMouse, catMouseRest, catRestPaws, catSceneScale, catSceneTop } from './desktop-assistant-cat-motion.js'

// Original artwork in a 120 × 120 coordinate space shared by both renderers.
const coats = {
  tuxedo: { fur: '#353539', shade: '#23242a', bib: '#f8efd9', iris: '#d0b05a', marks: 'blaze' },
  'orange-tabby': { fur: '#e9a15e', shade: '#ad5634', bib: '#ffe1b1', iris: '#8da755', marks: 'stripes' },
  'brown-tabby': { fur: '#b3906f', shade: '#694a3c', bib: '#f0caa0', iris: '#9abb6c', marks: 'stripes' },
  calico: { fur: '#f5e9d4', shade: '#d59b76', bib: '#fff7e6', iris: '#82a878', marks: 'patches' },
  white: { fur: '#fffdf9', shade: '#f5e9e2', bib: '#fffdf8', iris: '#3d2c33' },
  'blue-gray': { fur: '#8597ac', shade: '#53677e', bib: '#a9b9c7', iris: '#dcb967' },
  siamese: { fur: '#d9c8b1', shade: '#52404c', bib: '#644c56', iris: '#87bfda', marks: 'points' },
  'flame-point': { fur: '#fff0dc', shade: '#d38f6d', bib: '#e6a876', iris: '#8dbbcc', marks: 'points' },
  black: { fur: '#464454', shade: '#2f2c3b', bib: '#636070', iris: '#d4bb70' },
  'gray-white': { fur: '#8f96a5', shade: '#5d6575', bib: '#fff5ec', iris: '#a4ba85', marks: 'blaze' },
  'orange-white': { fur: '#e7a674', shade: '#a86144', bib: '#fff3dd', iris: '#a3b37d', marks: 'blaze' },
  tortoiseshell: { fur: '#594752', shade: '#362e39', bib: '#bd825b', iris: '#c7b67d', marks: 'patches' },
  torbie: { fur: '#aa816b', shade: '#655044', bib: '#edc8a6', iris: '#abb876', marks: 'torbie' },
  cream: { fur: '#e7caa3', shade: '#bd977d', bib: '#fff2d9', iris: '#9aa877' },
  silver: { fur: '#afbac5', shade: '#69798d', bib: '#e8ecf3', iris: '#96b49c', marks: 'stripes' },
}
const ink = '#5a464c'
// Keep the paths from catreferans.html in the reference coordinate system.
const body = 'M304 345C302 275 336 244 400 244C464 244 498 275 496 345Z'
const chest = 'M362 256Q400 272 438 256C444 288 434 334 400 334C366 334 356 288 362 256Z'
const head = 'M310 198C310 142 350 124 400 124C450 124 490 142 490 198C490 245 452 266 400 266C348 266 310 245 310 198Z'
const ears = 'M326 160C312 115 324 98 358 124C365 130 369 134 372 138M474 160C488 115 476 98 442 124C435 130 431 134 428 138'
const innerEars = 'M332 150C324 123 332 113 353 130C356 133 358 136 360 139ZM468 150C476 123 468 113 447 130C444 133 442 136 440 139Z'
const chin = 'M326 226C342 252 372 260 400 260C428 260 458 252 474 226C456 244 428 251 400 251C372 251 344 244 326 226Z'
const deskTop = 'M10 86Q60 84 110 86L117 113Q118 115 115 115H5Q2 115 3 113Z'
const deskEdge = 'M4 114H116V116Q116 118 113 118H7Q4 118 4 116Z'
const mouseShell = 'M-28 2C-28 -22 -16 -32 0 -32C16 -32 28 -22 28 2C28 22 16 32 0 32C-16 32 -28 22 -28 2Z'
const paths = new Map()
// Physical slots for the larger edge keys in the four typing rows.
const edgeKeySlots = new Set([14, 15, 28, 29, 41, 43, 55])

function keycapColor(slot) {
  if (slot === 57 || slot === 61 || (slot >= 90 && slot <= 93)) return '#ffb38a'
  if (edgeKeySlots.has(slot) || (slot >= 62 && slot <= 89)) return '#b7a6ed'
  if ((slot >= 2 && slot <= 11) || (slot >= 94 && slot <= 111)) return '#8ee1c7'
  return '#b7d7f7'
}

function path(commands) {
  if (!paths.has(commands)) paths.set(commands, new Path2D(commands))
  return paths.get(commands)
}

function fill(ctx, commands, color, outlineWidth = 0) {
  const outlinePath = path(commands)
  ctx.fillStyle = color
  ctx.fill(outlinePath)
  if (outlineWidth) stroke(ctx, commands, ink, outlineWidth)
}

function stroke(ctx, commands, color, width) {
  ctx.strokeStyle = color
  ctx.lineWidth = width
  ctx.stroke(path(commands))
}

function ellipse(ctx, x, y, rx, ry, color) {
  ctx.fillStyle = color
  ctx.beginPath()
  ctx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2)
  ctx.fill()
}

function tile(ctx, x, y, width, height, radius, color) {
  ctx.fillStyle = color
  ctx.beginPath()
  ctx.roundRect(x, y, width, height, radius)
  ctx.fill()
}

function rgb(ctx, left, right, y, hue = 0) {
  const gradient = ctx.createLinearGradient(left, y, right, y)
  gradient.addColorStop(0, `hsl(${189 + hue}, 100%, 72%)`)
  gradient.addColorStop(.36, `hsl(${238 + hue}, 100%, 73%)`)
  gradient.addColorStop(.7, `hsl(${324 + hue}, 100%, 69%)`)
  gradient.addColorStop(1, `hsl(${31 + hue}, 100%, 73%)`)
  return gradient
}

function drawTail(ctx, fur, tip, curl, sway) {
  ctx.save()
  referenceCoordinates(ctx)
  const mix = (upright, tucked) => upright + (tucked - upright) * curl
  const endX = mix(244 + sway * 14, 360)
  const endY = mix(202 + sway * 10, 310)
  ctx.beginPath()
  ctx.moveTo(316, 312)
  ctx.bezierCurveTo(mix(254, 238), mix(310, 329), mix(214 + sway * 8, 255), mix(252, 285), endX, endY)
  ctx.strokeStyle = ink
  ctx.lineWidth = 34
  ctx.stroke()
  ctx.strokeStyle = fur
  ctx.lineWidth = 25
  ctx.stroke()
  ellipse(ctx, endX, endY, 10, 10, tip)
  ctx.restore()
}

function referenceCoordinates(ctx) {
  ctx.transform(catSceneScale, 0, 0, catSceneScale, 60 - 400 * catSceneScale, catSceneTop)
}

function drawDesktop(ctx) {
  fill(ctx, deskEdge, '#c19481', 1)
  const wood = ctx.createLinearGradient(0, 85, 0, 115)
  wood.addColorStop(0, '#f7e6d8')
  wood.addColorStop(1, '#e8c9b7')
  fill(ctx, deskTop, wood, 1)
  const { x, y } = catMouseRest
  ellipse(ctx, x, y + .5, 11.6, 10.4, '#b195a1')
  ellipse(ctx, x, y, 11, 9.5, '#eed7e0')
  ellipse(ctx, x, y - .5, 9.5, 8.3, '#faeaf0')
}

function drawDevices(ctx, pose, accent) {
  const { keyboard, mouse } = pose.colors ?? {}
  tile(ctx, 31, 88, 80, 25, 3, '#3e3444')
  tile(ctx, 32, 90, 78, 22, 2.5, keyboard ?? rgb(ctx, 32, 110, 112, pose.rgbHue))
  tile(ctx, 32, 88.7, 78, 21.8, 2.5, keyboard ? `color-mix(in srgb, ${keyboard} 36%, #40364a)` : '#655b70')
  const presses = new Map()
  for (const [slot, key] of pose.keys ?? []) {
    const cap = catKeySlot(slot)
    presses.set(cap, Math.max(presses.get(cap) ?? 0, key.press))
  }
  for (const { slot, x, y, width, height } of catKeyboard) {
    const press = presses.get(slot) ?? 0
    const top = y + press * .65
    tile(ctx, x, top, width, height, .35, keycapColor(slot))
  }
  const { x: mouseX, y: mouseY } = catMouse(pose)
  ctx.save()
  ctx.translate(mouseX, mouseY)
  ctx.rotate(Math.PI)
  ctx.save()
  ctx.scale(.2, .24)
  fill(ctx, mouseShell, mouse ? `color-mix(in srgb, ${mouse} 60%, #fff4f7)` : '#fff4f7', 4)
  stroke(ctx, 'M-25 -5Q0 -2 25 -5M0 -31V-4', '#a8889c', 3)
  ctx.restore()
  ellipse(ctx, 0, 5.1, 3.5, 1.2, mouse ?? rgb(ctx, -4, 4, 5, pose.rgbHue))
  tile(ctx, -.8, -5.5, 1.6, 3.4, .6, '#80718a')
  if (pose.scroll) tile(ctx, -.65, -4.3 + pose.scroll, 1.3, .8, .35, '#faf3ff')
  for (const [index, [x, y, width, height]] of [[-.8, -5.5, 1.6, 3.4], [-5.6, -.5, 1.35, 1.8], [-5.6, 1.7, 1.35, 1.8]].entries()) {
    const pressure = pose.clicks?.[index + 2] ?? 0
    if (!pressure) continue
    ctx.globalAlpha = pressure
    tile(ctx, x, y, width, height, .55, accent)
  }
  ctx.restore()
}

function drawInputFeedback(ctx, pose, accent) {
  for (const { slot, x, y, width, height } of catKeyboard) {
    const press = Math.max(pose.keys?.get(slot)?.press ?? 0, slot === catKeySlot(114) ? pose.keys?.get(114)?.press ?? 0 : 0)
    if (press === 0) continue
    ctx.globalAlpha = press
    tile(ctx, x, y + .65 * press + height - 1.2, width, 1.2, .25, accent)
  }
  ctx.globalAlpha = 1
  const mouse = catMouse(pose)
  ctx.save()
  ctx.translate(mouse.x, mouse.y)
  ctx.rotate(Math.PI)
  for (const [index, offset] of [-4.4, 2.9].entries()) {
    const pressure = pose.clicks?.[index] ?? 0
    if (pressure === 0) continue
    ctx.globalAlpha = pressure
    tile(ctx, offset, -5.2, 1.5, 2.8, .6, accent)
  }
  ctx.restore()
}

function drawFrontPaws(ctx, pose, coat, curl, kind, strength, knead, groom) {
  if (curl === 1) return
  ctx.save()
  if (pose.carry && !pose.reduced) {
    ctx.translate(60, 75)
    ctx.rotate(pose.carry * .12)
    ctx.scale(.96, 1.06)
    ctx.translate(-60, -78)
  }
  for (const [side, rest] of Object.entries(catRestPaws)) {
    const paw = { ...rest, lift: 0, grip: 0, reach: 0, ...pose.paws?.[side] }
    const relaxed = 1 - paw.reach
    if (side === 'left') {
      paw.x += 8 * groom * relaxed
      paw.y -= ((kind === 'wave' ? 12 * strength : 0) + 20 * groom + 6 * Math.max(0, knead)) * relaxed
    } else {
      paw.y += 6 * Math.min(0, knead) * relaxed
    }
    const { shoulder, elbow, wrist, angle } = catArm(side, paw, pose)
    ctx.save()
    ctx.globalAlpha = 1 - curl
    if (kind === 'hop') ctx.translate(0, -6 * strength * relaxed)
    ctx.beginPath()
    ctx.moveTo(shoulder.x, shoulder.y)
    ctx.quadraticCurveTo(elbow.x, elbow.y, wrist.x, wrist.y)
    ctx.strokeStyle = ink
    ctx.lineWidth = 38 * catSceneScale
    ctx.stroke()
    ctx.strokeStyle = coat.fur
    ctx.lineWidth = 29 * catSceneScale
    ctx.stroke()
    ctx.translate(wrist.x, wrist.y)
    ctx.rotate(angle)
    ellipse(ctx, 0, 0, 22 * catSceneScale, 18 * catSceneScale, ink)
    ellipse(ctx, 0, 0, 17.5 * catSceneScale, 13.5 * catSceneScale, coat.fur)
    ellipse(ctx, 0, -.15, 6.5 * catSceneScale, 4.5 * catSceneScale, '#ffc2d1')
    stroke(ctx, 'M-1 .9L-.7 1.65M0 1V1.8M1 .9L.7 1.65', ink, .38)
    ctx.restore()
  }
  ctx.restore()
}

export function drawAssistantCat(ctx, size, coat, pose = {}) {
  const base = coats[coat] ?? coats.tuxedo
  const palette = pose.colors ? {
    ...base,
    fur: pose.colors.fur,
    shade: `color-mix(in srgb, ${pose.colors.fur} 62%, ${ink})`,
    bib: `color-mix(in srgb, ${pose.colors.fur} 38%, #fff8eb)`,
    iris: pose.colors.eyes,
  } : base
  const { fur, shade, bib, iris, marks } = palette
  const { sleeping = false, pet = 0, tilt = 0, carry = 0, blink = false, notification = false, reduced = false, accent = '#635bff' } = pose
  ctx.save()
  ctx.scale(size / 120, size / 120)
  ctx.lineCap = ctx.lineJoin = 'round'
  ctx.save()
  const reaction = !sleeping && !reduced ? pose.reaction : undefined
  const kind = reaction?.kind
  const progress = reaction?.progress ?? 0
  const strength = reaction?.strength ?? 0
  const curl = pose.curl ?? Number(sleeping)
  const yawn = kind === 'sleep' ? Math.sin(Math.PI * Math.min(1, progress / .65)) : kind === 'yawn' ? strength : 0
  const knead = kind === 'knead' ? strength * Math.sin(progress * Math.PI * 4) : 0
  const groom = kind === 'groom' ? strength : 0
  const x = (pose.x ?? 0) * (1 - (pose.daydream ?? 0)) + (kind === 'look-around' ? strength * Math.sin(progress * Math.PI * 3) : 0)
  const y = (pose.y ?? 0) * (1 - (pose.daydream ?? 0)) + (kind === 'sniff' ? strength * Math.sin(progress * Math.PI * 5) * 1.4 : 0)
  const waking = kind === 'wake' ? strength * Math.sin(progress * Math.PI * 2) : 0
  if (kind === 'hop') ctx.translate(0, -6 * strength)
  if (reaction?.kind === 'stretch' || reaction?.kind === 'breathe') {
    ctx.translate(60, 105)
    ctx.scale(1 + .045 * strength, 1 + (reaction.kind === 'stretch' ? -.11 : .024) * strength)
    ctx.translate(-60, -105)
  }
  if (carry && !reduced) {
    ctx.translate(60, 75)
    ctx.rotate(carry * .12)
    ctx.scale(.96, 1.06)
    ctx.translate(-60, -78)
  }

  const { shear, heightScale, offsetX, offsetY } = catBodyTransform(pose)
  ctx.save()
  ctx.transform(1, 0, shear, heightScale, offsetX, offsetY)
  const tailReaction = kind === 'tail' ? Math.sin(progress * Math.PI * 4) * strength * .35 : 0
  drawTail(ctx, fur, bib, curl, reduced ? 0 : (pose.tailSway ?? 0) + tailReaction)

  ctx.save()
  ctx.translate(60, 86)
  ctx.scale(1 + .24 * curl, 1 - .55 * curl)
  ctx.translate(-60, -86)
  ctx.save()
  referenceCoordinates(ctx)
  fill(ctx, body, fur, 4.5)
  ctx.clip(path(body))
  ctx.globalAlpha = .55
  fill(ctx, 'M312 338C314 292 338 265 368 258C334 275 328 308 330 338Z', shade)
  ctx.globalAlpha = 1
  if (marks === 'patches' || marks === 'torbie') {
    ellipse(ctx, 332, 296, 22, 26, '#be7651')
    ellipse(ctx, 468, 302, 18, 22, '#514248')
  }
  if (marks === 'stripes' || marks === 'torbie') stroke(ctx, 'M483 285Q467 292 455 306M491 302Q474 310 464 325', shade, 6)
  if (marks === 'blaze' || marks === 'patches' || marks === 'torbie') fill(ctx, chest, bib)
  ctx.restore()
  ctx.restore()
  ctx.restore()

  ctx.save()
  const neckY = catSceneTop + 250 * catSceneScale
  ctx.translate(shear * neckY + offsetX, (heightScale - 1) * neckY + offsetY)
  ctx.translate(-5 * curl, 17 * curl)
  ctx.translate(60 + x * 2, neckY + y * 1.3 + (reduced ? 0 : pet * 1.4))
  ctx.rotate(.08 * curl + tilt + x * .04 + (pose.bodyLean ?? 0) * .08)
  if (kind === 'tilt') ctx.rotate(strength * .15)
  if (waking) ctx.rotate(waking * .09)
  if (kind === 'shake') ctx.rotate(Math.sin(progress * Math.PI * 6) * strength * .16)
  ctx.translate(-60, -neckY)
  referenceCoordinates(ctx)
  fill(ctx, ears, marks === 'points' ? shade : fur, 4.5)
  fill(ctx, innerEars, marks === 'points' ? bib : '#ffb7c5')
  fill(ctx, head, fur, 4.5)
  ctx.save()
  ctx.clip(path(head))
  if (marks === 'patches' || marks === 'torbie') {
    fill(ctx, 'M308 122C362 122 384 152 368 186C344 198 314 190 308 164Z', '#cd794d')
    fill(ctx, 'M494 122C446 122 434 148 452 178C468 188 492 180 494 156Z', '#47404a')
  }
  if (marks === 'blaze') fill(ctx, 'M400 126Q393 174 376 193Q361 218 327 226Q400 281 473 226Q443 218 424 193Q406 170 400 126Z', bib)
  if (marks === 'stripes' || marks === 'torbie') {
    stroke(ctx, 'M378 156L386 135L400 150L414 135L422 156M312 184L336 188M310 198L334 199M488 184L464 188M490 198L466 199', shade, 5)
  }
  if (marks === 'points') ellipse(ctx, 400, 204, 64, 44, shade)
  else {
    ctx.globalAlpha = .72
    fill(ctx, chin, shade)
    if (!marks) stroke(ctx, 'M390 129C390 138 391 143 391 147M400 126V151M410 129C410 138 409 143 409 147', coat === 'white' ? '#ead7ce' : shade, 4.5)
  }
  ctx.restore()
  stroke(ctx, head, ink, 4.5)
  ctx.globalAlpha = .42
  ellipse(ctx, 342, 216, 15, 8, '#ff9eb5')
  ellipse(ctx, 458, 216, 15, 8, '#ff9eb5')
  ctx.globalAlpha = 1

  const eyesClosed = curl > .18 || blink || pet > .18 || (kind === 'wake' && progress < .18)
    || (kind === 'smile' && strength > .16) || yawn > .4 || groom > .35
  for (const [eye, blinkPath] of [[362, 'M349 195Q362 204 375 195'], [438, 'M425 195Q438 204 451 195']]) {
    if (eyesClosed || (eye === 362 && kind === 'wink' && strength > .2)) {
      stroke(ctx, blinkPath, marks === 'blaze' ? bib : ink, 4)
      continue
    }
    const eyeX = eye + x * 2.5
    const eyeY = 194 + y * 2.5
    const classicEyes = coat === 'white' && !pose.colors
    ellipse(ctx, eye, 194, 13, 14.5, iris)
    if (!classicEyes || pose.near) ellipse(ctx, eyeX, eyeY, (classicEyes ? 9 : 8) + (pose.near ?? 0) * 2, 10.5, '#23191d')
    ellipse(ctx, eyeX - 5, eyeY - 6, 4.6, 4.6, '#fff')
    ellipse(ctx, eyeX + 5, eyeY + 5, 2.2, 2.2, '#fffaf3')
  }
  ellipse(ctx, 400, 209, 5.5, 3.8, '#ff8fa3')
  stroke(ctx, 'M386 216Q393 224 400 216Q407 224 414 216', ink, 3.6)
  if (yawn > .05 || kind === 'surprise') {
    const opening = kind === 'surprise' ? strength : yawn
    ellipse(ctx, 400, 224, 7 + 9 * opening, 2 + 11 * opening, ink)
  }
  if (groom > .35) ellipse(ctx, 394, 226, 6, 7 * groom, '#e38da7')
  const whiskers = marks === 'blaze' || marks === 'patches' ? '#dca393' : '#7a6269'
  stroke(ctx, 'M322 204Q305 201 296 204M324 215Q307 216 299 221M478 204Q495 201 504 204M476 215Q493 216 501 221', whiskers, 3)
  ctx.restore()

  if (notification) {
    fill(ctx, 'M87 34H101V44H87Z', accent, 1.6)
    stroke(ctx, 'M89 36L94 40L99 36', '#ffffff', 1.4)
  }
  ctx.restore()
  drawDesktop(ctx)
  drawDevices(ctx, pose, accent)
  drawFrontPaws(ctx, pose, palette, curl, kind, strength, knead, groom)
  drawInputFeedback(ctx, pose, accent)
  ctx.restore()
}
