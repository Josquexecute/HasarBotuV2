import { catArm, catKeyboard, catKeySlot, catMouse } from './desktop-assistant-cat-motion.js'

// Original artwork in a 120 × 120 coordinate space shared by both renderers.
const coats = {
  tuxedo: { fur: '#353539', shade: '#23242a', bib: '#f8efd9', iris: '#d0b05a', marks: 'blaze' },
  'orange-tabby': { fur: '#e9a15e', shade: '#ad5634', bib: '#ffe1b1', iris: '#8da755', marks: 'stripes' },
  'brown-tabby': { fur: '#b3906f', shade: '#694a3c', bib: '#f0caa0', iris: '#9abb6c', marks: 'stripes' },
  calico: { fur: '#f5e9d4', shade: '#d59b76', bib: '#fff7e6', iris: '#82a878', marks: 'patches' },
  white: { fur: '#fff7ed', shade: '#ded3d7', bib: '#fffdf8', iris: '#6ca4b3' },
  'blue-gray': { fur: '#8597ac', shade: '#53677e', bib: '#a9b9c7', iris: '#dcb967' },
}
const ink = '#292631'
const body = 'M35 77Q42 62 64 62Q80 62 87 85Q94 104 73 105H44Q26 104 35 77Z'
const head = 'M28 51Q26 43 29 23Q31 16 35 20L49 33Q58 30 66 33L79 20Q85 15 86 25L88 49Q91 56 87 64Q82 75 60 77Q36 77 29 66Q24 59 28 51Z'
const paths = new Map()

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

function drawDesk(ctx, pose, coat, accent) {
  tile(ctx, 30, 89, 87, 29, 3.5, '#232937')
  tile(ctx, 31, 92, 85, 25, 2.5, rgb(ctx, 31, 116, 112, pose.rgbHue))
  tile(ctx, 31, 89, 85, 26, 2.5, '#3d4559')
  const presses = new Map()
  for (const [slot, key] of pose.keys ?? []) {
    const cap = catKeySlot(slot)
    presses.set(cap, Math.max(presses.get(cap) ?? 0, key.press))
  }
  for (const { slot, x, y, width, height } of catKeyboard) {
    const press = presses.get(slot) ?? 0
    tile(ctx, x, y + press, width, height, .75, '#dbe5f0')
    if (press > 0) {
      ctx.globalAlpha = press
      tile(ctx, x, y + press, width, height, .75, accent)
      ctx.globalAlpha = 1
    }
  }
  const { x: mouseX, y: mouseY } = catMouse(pose)
  ellipse(ctx, mouseX, mouseY + 1.5, 9, 11, '#232937')
  ellipse(ctx, mouseX, mouseY + .5, 8, 10, rgb(ctx, mouseX - 8, mouseX + 8, mouseY, pose.rgbHue))
  ellipse(ctx, mouseX, mouseY - .7, 7, 8.1, '#3d4559')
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
  if (pose.sleeping || pose.reduced || pose.carry) return
  for (const [side, paw] of Object.entries(pose.paws ?? {})) {
    if (paw.reach <= .015) continue
    const { shoulder, elbow, wrist, angle } = catArm(side, paw)
    ctx.save()
    ctx.globalAlpha = Math.min(1, paw.reach * 1.6)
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
  const palette = coats[coat] ?? coats.tuxedo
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
  const settle = kind === 'sleep' ? Math.max(0, (progress - .44) / .56) : 0
  const curl = sleeping ? 1 : settle * settle * (3 - 2 * settle)
  const yawn = kind === 'sleep' ? Math.sin(Math.PI * Math.min(1, progress / .65)) : kind === 'yawn' ? strength : 0
  const knead = kind === 'knead' ? strength * Math.sin(progress * Math.PI * 4) : 0
  const groom = kind === 'groom' ? strength : 0
  const x = (pose.x ?? 0) + (kind === 'look-around' ? strength * Math.sin(progress * Math.PI * 3) : 0)
  const y = (pose.y ?? 0) + (kind === 'sniff' ? strength * Math.sin(progress * Math.PI * 5) * 1.4 : 0)
  const waking = kind === 'wake' ? strength * Math.sin(progress * Math.PI * 3) : 0
  if (reaction?.kind === 'hop') ctx.translate(0, -10 * strength)
  if (reaction?.kind === 'stretch' || reaction?.kind === 'breathe') {
    ctx.translate(60, 105)
    ctx.scale(1 + .09 * strength, 1 + (reaction.kind === 'stretch' ? -.16 : .035) * strength)
    ctx.translate(-60, -105)
  }
  if (carry && !reduced) {
    ctx.translate(60, 75)
    ctx.rotate(carry * .12)
    ctx.scale(.96, 1.06)
    ctx.translate(-60, -78)
  }

  if (curl < 1) {
    ctx.save()
    ctx.globalAlpha = 1 - curl
    const tail = 'M81 95C99 99 111 84 99 73C94 68 88 73 93 78'
    if (reaction?.kind === 'tail') {
      ctx.translate(82, 95)
      ctx.rotate(Math.sin(reaction.progress * Math.PI * 4) * strength * .62)
      ctx.translate(-82, -95)
    }
    stroke(ctx, tail, ink, 14)
    stroke(ctx, tail, shade, 9.4)
    ctx.restore()
  }

  ctx.save()
  ctx.translate(curl, 31 * curl)
  ctx.scale(1 + .1 * curl, 1 - .3 * curl)
  fill(ctx, body, fur, true)
  ctx.save()
  ctx.clip(path(body))
  if (marks === 'patches') fill(ctx, 'M67 59Q92 60 91 78Q81 74 77 83Q66 88 61 74Z', '#be7651')
  if (marks === 'stripes') stroke(ctx, 'M81 76L71 80M86 84L76 88', shade, 3.5)
  fill(ctx, 'M33 97Q48 93 44 77L71 75Q64 93 76 102L59 109H36Z', bib)
  ctx.restore()
  if (!sleeping) {
    ctx.save()
    ctx.globalAlpha = (1 - curl) * (1 - Math.min(1, (pose.paws?.left.reach ?? 0) * 1.6))
    ctx.translate(10 * groom, (kind === 'wave' ? -16 * strength : 0) - 8 * Math.max(0, knead) - 29 * groom)
    fill(ctx, 'M44 89Q38 93 40 101Q41 105 52 104Q57 103 56 98L55 91', bib, true)
    stroke(ctx, 'M46 101V103', shade, 1.4)
    ctx.restore()
    ctx.save()
    ctx.globalAlpha = (1 - curl) * (1 - Math.min(1, (pose.paws?.right.reach ?? 0) * 1.6))
    ctx.translate(0, 8 * Math.min(0, knead))
    fill(ctx, 'M62 91Q60 96 61 101Q64 106 73 104Q79 103 77 98L74 90', bib, true)
    stroke(ctx, 'M69 101V103', shade, 1.4)
    ctx.restore()
  }
  ctx.restore()

  ctx.save()
  ctx.translate(-6 * curl, 27 * curl)
  ctx.rotate(.08 * curl)
  ctx.translate(58 + x * 4, 73 + y * 2 + (reduced ? 0 : pet * 3))
  ctx.rotate(tilt + x * .085)
  if (reaction?.kind === 'tilt') ctx.rotate(strength * .28)
  if (waking) ctx.rotate(waking * .16)
  if (reaction?.kind === 'shake') ctx.rotate(Math.sin(reaction.progress * Math.PI * 6) * strength * .25)
  ctx.translate(-58, -73)
  fill(ctx, head, fur, true)
  ctx.save()
  ctx.clip(path(head))
  if (marks === 'patches') {
    fill(ctx, 'M26 16L55 30Q46 37 49 48Q47 62 27 61Z', '#cd794d')
    fill(ctx, 'M89 16L64 31Q68 37 65 44Q63 55 91 54Z', '#47404a')
  }
  if (marks === 'blaze') fill(ctx, 'M56 33Q53 49 47 55Q40 62 31 65Q56 88 85 65Q73 64 64 55Q57 43 56 33Z', bib)
  if (marks === 'stripes') {
    stroke(ctx, 'M50 34L54 43M58 33L59 44M66 34L64 42M29 48L36 51M28 55L35 57M87 47L79 50M88 54L80 56', shade, 3.1)
  }
  if (marks !== 'blaze') fill(ctx, 'M41 63Q50 55 57 60Q68 55 78 64Q73 77 58 77Q44 76 41 63Z', bib)
  ctx.restore()
  fill(ctx, 'M33 26L44 35L32 44Z M81 25L83 44L72 35Z', '#c3878c')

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
      ellipse(ctx, eye + x * 2.6, eyeY, 2, 4, '#22222c')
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

  if (curl > 0) {
    ctx.save()
    ctx.globalAlpha = curl
    const curledTail = 'M89 92C114 100 81 104 70 101'
    stroke(ctx, curledTail, ink, 13)
    stroke(ctx, curledTail, shade, 8.5)
    ctx.restore()
  }
  if (notification) {
    fill(ctx, 'M93 23H111V36H93Z', accent, true)
    stroke(ctx, 'M95 26L102 31L109 26', '#ffffff', 2.1)
  }
  ctx.restore()
  drawDesk(ctx, pose, palette, accent)
  ctx.restore()
}
