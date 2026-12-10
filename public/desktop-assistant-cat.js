import { catArm, catBodyTransform, catKeyboard, catKeySlot, catMouse } from './desktop-assistant-cat-motion.js'

// Original artwork in a 120 × 120 coordinate space shared by both renderers.
const coats = {
  tuxedo: { fur: '#353539', shade: '#23242a', bib: '#f8efd9', iris: '#d0b05a', marks: 'blaze' },
  'orange-tabby': { fur: '#e9a15e', shade: '#ad5634', bib: '#ffe1b1', iris: '#8da755', marks: 'stripes' },
  'brown-tabby': { fur: '#b3906f', shade: '#694a3c', bib: '#f0caa0', iris: '#9abb6c', marks: 'stripes' },
  calico: { fur: '#f5e9d4', shade: '#d59b76', bib: '#fff7e6', iris: '#82a878', marks: 'patches' },
  white: { fur: '#fff7ed', shade: '#ded3d7', bib: '#fffdf8', iris: '#6ca4b3' },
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
const ink = '#292631'
const body = 'M47 54Q58 48 69 54C76 59 72 70 76 78C80 87 77 94 71 97Q58 101 45 97C39 94 36 87 40 78C44 70 40 59 47 54Z'
const chest = 'M48 55Q58 60 68 55C70 65 66 71 69 80Q73 90 66 95Q58 99 50 95Q43 90 47 80C50 71 46 65 48 55Z'
const head = 'M28 51Q26 45 29 25Q30 18 35 22L48 34Q58 30 67 34L80 22Q85 18 86 26L87 48Q92 57 87 65Q80 76 59 77Q37 77 29 67Q23 60 28 51Z'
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

function fill(ctx, commands, color, outline = false) {
  const outlinePath = path(commands)
  ctx.fillStyle = color
  ctx.fill(outlinePath)
  if (outline) stroke(ctx, commands, ink, 2.4)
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
  const mix = (upright, tucked) => upright + (tucked - upright) * curl
  const endX = mix(108 + sway * 4, 82)
  const endY = mix(61 + sway * 3, 97)
  ctx.beginPath()
  ctx.moveTo(mix(72, 88), mix(93, 94))
  ctx.bezierCurveTo(mix(91, 99), mix(97, 90), mix(104, 109), mix(87, 94), 103, mix(77, 99))
  ctx.bezierCurveTo(mix(102, 99), mix(70, 103), mix(102 + sway * 4, 87), mix(65, 100), endX, endY)
  ctx.strokeStyle = ink
  ctx.lineWidth = 10
  ctx.stroke()
  ctx.strokeStyle = fur
  ctx.lineWidth = 7.3
  ctx.stroke()
  ctx.beginPath()
  ctx.moveTo(mix(105 + sway * 4, 88), mix(66 + sway * 3, 99))
  ctx.quadraticCurveTo(mix(106 + sway * 4, 85), mix(63 + sway * 3, 99), endX, endY)
  ctx.strokeStyle = tip
  ctx.lineWidth = 3.4
  ctx.stroke()
}

function drawDesk(ctx, pose, coat, accent, curl) {
  const { keyboard, mouse } = pose.colors ?? {}
  tile(ctx, 30, 89, 87, 29, 3.5, '#232937')
  tile(ctx, 31, 92, 85, 25, 2.5, keyboard ?? rgb(ctx, 31, 116, 112, pose.rgbHue))
  tile(ctx, 31, 89, 85, 26, 2.5, keyboard ? `color-mix(in srgb, ${keyboard} 40%, #232937)` : '#3d4559')
  const presses = new Map()
  for (const [slot, key] of pose.keys ?? []) {
    const cap = catKeySlot(slot)
    presses.set(cap, Math.max(presses.get(cap) ?? 0, key.press))
  }
  for (const { slot, x, y, width, height } of catKeyboard) {
    const press = presses.get(slot) ?? 0
    tile(ctx, x, y + press, width, height, .75, keycapColor(slot))
    if (press > 0) {
      ctx.globalAlpha = press
      tile(ctx, x, y + press, width, height, .75, accent)
      ctx.globalAlpha = 1
    }
  }
  const { x: mouseX, y: mouseY } = catMouse(pose)
  ctx.save()
  ctx.translate(mouseX, mouseY)
  ctx.scale(.78, .78)
  ctx.translate(-mouseX, -mouseY)
  ellipse(ctx, mouseX, mouseY + 1.5, 9, 11, '#232937')
  ellipse(ctx, mouseX, mouseY + .5, 8, 10, mouse ?? rgb(ctx, mouseX - 8, mouseX + 8, mouseY, pose.rgbHue))
  ellipse(ctx, mouseX, mouseY - .7, 7, 8.1, mouse ? `color-mix(in srgb, ${mouse} 40%, #232937)` : '#3d4559')
  for (const [index, offset] of [-5.8, .8].entries()) {
    const click = pose.clicks?.[index] ?? 0
    tile(ctx, mouseX + offset, mouseY + .1 + click * .7, 5, 6, 1.4, '#eff5fc')
    if (click > 0) {
      ctx.globalAlpha = click
      tile(ctx, mouseX + offset, mouseY + .1 + click * .7, 5, 6, 1.4, accent)
      ctx.globalAlpha = 1
    }
  }
  const middle = pose.clicks?.[2] ?? 0
  tile(ctx, mouseX - .9, mouseY + .9, 1.8, 4, .65, '#70edff')
  if (pose.scroll) {
    const y = mouseY + 2.4 + pose.scroll * 1.3
    tile(ctx, mouseX - .85, y, 1.7, 1, .4, '#182539')
  }
  if (middle > 0) {
    ctx.globalAlpha = middle
    tile(ctx, mouseX - 1.1, mouseY + .9, 2.2, 4, .65, accent)
    ctx.globalAlpha = 1
  }
  for (const [index, y] of [mouseY - 6, mouseY - 2.5].entries()) {
    const click = pose.clicks?.[index + 3] ?? 0
    tile(ctx, mouseX - 6, y, 2.1, 2.5, .7, '#67758b')
    if (click > 0) {
      ctx.globalAlpha = click
      tile(ctx, mouseX - 6, y, 2.1, 2.5, .7, accent)
      ctx.globalAlpha = 1
    }
  }
  ctx.restore()
  if (pose.sleeping || pose.reduced || pose.carry) return
  for (const [side, paw] of Object.entries(pose.paws ?? {})) {
    if (paw.reach <= .015) continue
    const { shoulder, elbow, wrist, angle } = catArm(side, paw, pose)
    ctx.save()
    ctx.globalAlpha = Math.min(1, paw.reach * 1.6) * (1 - curl)
    ctx.beginPath()
    ctx.moveTo(shoulder.x, shoulder.y)
    ctx.quadraticCurveTo(elbow.x, elbow.y, (elbow.x + wrist.x) / 2, (elbow.y + wrist.y) / 2)
    ctx.lineTo(wrist.x, wrist.y)
    ctx.strokeStyle = ink
    ctx.lineWidth = 8.5
    ctx.stroke()
    ctx.strokeStyle = coat.fur
    ctx.lineWidth = 6.5
    ctx.stroke()
    ctx.translate(wrist.x, wrist.y)
    ctx.rotate(angle)
    ellipse(ctx, 0, .45, 3.8, 3.05, ink)
    ellipse(ctx, 0, .45, 3.05, 2.25, coat.bib)
    stroke(ctx, 'M-.9 1.2L-1 2.1M.9 1.2L1 2.1', coat.shade, .55)
    ctx.restore()
  }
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
  ctx.translate(0, -11)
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
  ctx.translate(0, 11)
  ctx.transform(1, 0, shear, heightScale, offsetX, offsetY)
  ctx.translate(0, -11)
  drawTail(ctx, fur, bib, curl, kind === 'tail' ? Math.sin(progress * Math.PI * 4) * strength : 0)

  ctx.save()
  ctx.translate(-8 * curl, 44 * curl)
  ctx.scale(1 + .24 * curl, 1 - .44 * curl)
  fill(ctx, body, fur, true)
  ctx.save()
  ctx.clip(path(body))
  fill(ctx, 'M37 73Q46 75 47 88L51 100H32Z M79 73Q70 75 69 88L65 100H84Z', shade)
  if (marks === 'patches' || marks === 'torbie') fill(ctx, 'M65 56Q86 55 82 76Q74 80 65 72Z', '#be7651')
  if (marks === 'stripes' || marks === 'torbie') stroke(ctx, 'M79 70L70 74M81 78L73 82', shade, 3)
  fill(ctx, chest, bib)
  ctx.restore()
  stroke(ctx, 'M45 78Q40 85 43 94M71 78Q76 85 73 94', shade, 1.35)
  if (!sleeping) {
    ctx.save()
    ctx.globalAlpha = (1 - curl) * (1 - Math.min(1, (pose.paws?.left.reach ?? 0) * 1.6))
    ctx.translate(10 * groom, -(kind === 'wave' ? 16 * strength : 0) - 8 * Math.max(0, knead) - 21 * groom)
    fill(ctx, 'M44 65Q51 69 53 82L54 89Q53 94 48 94Q42 94 42 90L42 74Z', fur)
    stroke(ctx, 'M43 74L42 89Q41 93 48 93Q54 93 54 89L52 78', shade, 1.45)
    fill(ctx, 'M44 88Q48 85 52 88Q54 92 48 92Q43 92 44 88Z', bib)
    ctx.restore()
    ctx.save()
    ctx.globalAlpha = (1 - curl) * (1 - Math.min(1, (pose.paws?.right.reach ?? 0) * 1.6))
    ctx.translate(0, 8 * Math.min(0, knead))
    fill(ctx, 'M72 65Q65 69 63 82L62 89Q63 94 68 94Q74 94 74 90L74 74Z', fur)
    stroke(ctx, 'M73 74L74 89Q75 93 68 93Q62 93 62 89L64 78', shade, 1.45)
    fill(ctx, 'M72 88Q68 85 64 88Q62 92 68 92Q73 92 72 88Z', bib)
    ctx.restore()
  }
  ctx.restore()
  ctx.restore()

  ctx.save()
  ctx.globalAlpha = 1 - curl
  fill(ctx, 'M42 91Q47 91 48 96Q47 100 41 99Q34 99 35 96Q37 92 42 91Z', bib, true)
  fill(ctx, 'M74 91Q69 91 68 96Q69 100 75 99Q82 99 81 96Q79 92 74 91Z', bib, true)
  stroke(ctx, 'M39 96L38 98M43 96V98M73 96V98M77 96L78 98', shade, 1)
  ctx.restore()

  ctx.save()
  const neckY = 54
  ctx.translate(shear * neckY + offsetX, (heightScale - 1) * neckY + offsetY)
  ctx.translate(-9 * curl, 35 * curl)
  ctx.rotate(.08 * curl)
  ctx.translate(58 + x * 3, 73 + y * 1.6 + (reduced ? 0 : pet * 2))
  ctx.rotate(tilt + x * .055 + (pose.bodyLean ?? 0) * .10)
  if (kind === 'tilt') ctx.rotate(strength * .15)
  if (waking) ctx.rotate(waking * .09)
  if (kind === 'shake') ctx.rotate(Math.sin(progress * Math.PI * 6) * strength * .16)
  ctx.translate(-58, -73)
  // Keep the ear tips at the top of the frame while exposing the seated torso.
  ctx.translate(58, 21)
  ctx.scale(.86, .74)
  ctx.translate(-58, -21)
  fill(ctx, head, fur, true)
  ctx.save()
  ctx.clip(path(head))
  if (marks === 'patches' || marks === 'torbie') {
    fill(ctx, 'M26 16L55 30Q46 37 49 48Q47 62 27 61Z', '#cd794d')
    fill(ctx, 'M89 16L64 31Q68 37 65 44Q63 55 91 54Z', '#47404a')
  }
  if (marks === 'blaze') fill(ctx, 'M56 33Q53 49 47 55Q40 62 31 65Q56 88 85 65Q73 64 64 55Q57 43 56 33Z', bib)
  if (marks === 'stripes' || marks === 'torbie') {
    stroke(ctx, 'M50 34L54 43M58 33L59 44M66 34L64 42M29 48L36 51M28 55L35 57M87 47L79 50M88 54L80 56', shade, 3.1)
  }
  if (marks === 'points') fill(ctx, 'M42 62Q43 49 57 51Q72 49 77 62Q74 75 58 76Q45 75 42 62Z', shade)
  else if (marks !== 'blaze') fill(ctx, 'M41 63Q50 55 57 60Q68 55 78 64Q73 77 58 77Q44 76 41 63Z', bib)
  ctx.restore()
  fill(ctx, 'M33 26L44 35L32 44Z M81 25L83 44L72 35Z', marks === 'points' ? shade : '#c3878c')

  const eyeY = 53 + y * 1.5
  if (curl > .18 || blink || pet > .18 || (kind === 'wake' && progress < .18)
      || (kind === 'smile' && strength > .16) || yawn > .4 || groom > .35) {
    stroke(ctx, sleeping ? 'M38 53Q43 58 49 53M65 53Q70 58 76 53' : 'M38 55Q44 49 49 55M65 55Q71 49 76 55', marks === 'blaze' ? bib : ink, 2.2)
  } else {
    for (const eye of [44, 71]) {
      if (eye === 44 && reaction?.kind === 'wink' && strength > .2) {
        stroke(ctx, 'M38 55Q44 49 49 55', marks === 'blaze' ? bib : ink, 2.2)
        continue
      }
      ellipse(ctx, eye, 53, 5.6, 6.4, ink)
      ellipse(ctx, eye, 53, 4.5, 5.3, iris)
      ellipse(ctx, eye + x * 2.6, eyeY, 2 + (pose.near ?? 0) * 1.45, 4 + (pose.near ?? 0) * .35, '#22222c')
      ellipse(ctx, eye - 1 + x * 2.6, eyeY - 1.9, 1, 1.1, '#fffaf3')
    }
  }
  fill(ctx, 'M54 59Q57 57 61 59Q62 61 58 63Q55 62 54 59Z', '#925267')
  stroke(ctx, 'M58 62V65Q54 69 51 65M58 65Q62 69 65 65', ink, 1.35)
  if (yawn > .05 || kind === 'surprise') {
    const opening = kind === 'surprise' ? strength : yawn
    ellipse(ctx, 58, 66, 3 + 3 * opening, 1 + 5 * opening, ink)
  }
  if (groom > .35) ellipse(ctx, 56, 67, 2.1, 2.5 * groom, '#e38da7')
  const whiskers = marks === 'blaze' || marks === 'patches' ? '#e2b9a4' : '#725965'
  stroke(ctx, 'M36 61L22 57M35 65L23 66M80 61L94 57M81 65L93 66', whiskers, 1.6)
  ctx.restore()

  if (notification) {
    fill(ctx, 'M93 23H111V36H93Z', accent, true)
    stroke(ctx, 'M95 26L102 31L109 26', '#ffffff', 2.1)
  }
  ctx.restore()
  drawDesk(ctx, pose, palette, accent, curl)
  ctx.restore()
}
