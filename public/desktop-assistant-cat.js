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

function rgb(ctx, left, right, y) {
  const gradient = ctx.createLinearGradient(left, y, right, y)
  gradient.addColorStop(0, '#70edff')
  gradient.addColorStop(.36, '#767bff')
  gradient.addColorStop(.7, '#ff61bf')
  gradient.addColorStop(1, '#ffbd76')
  return gradient
}

function drawDesk(ctx, pose, coat, accent) {
  const left = 34
  const top = 96
  const width = 5.5
  const rowWidths = [14, 14, 13, 13]
  tile(ctx, 29, 94, 88, 24, 4, '#232937')
  tile(ctx, 30, 97, 86, 19.5, 3, rgb(ctx, 30, 116, 109))
  tile(ctx, 30, 94, 86, 21, 3, '#3d4559')
  const paws = {}
  const hit = (slot, x, y, span, side) => {
    const press = pose.keys?.get(slot)?.press ?? 0
    if (press > .025 && (!paws[side] || paws[side].press <= press)) paws[side] = { x: x + span / 2, y: y + 1.5, press }
    tile(ctx, x, y + press, span, 3.3, .9, '#dbe5f0')
    if (press > 0) {
      ctx.globalAlpha = press
      tile(ctx, x, y + press, span, 3.3, .9, accent)
      ctx.globalAlpha = 1
    }
  }
  for (let row = 0; row < rowWidths.length; row++) {
    for (let column = 0; column < rowWidths[row]; column++) {
      hit(row * 14 + column + 1, left + column * width + row * .7, top + row * 3.6,
        width - 1, column <= (row === 3 ? 6 : 5) ? 'left' : 'right')
    }
  }
  tile(ctx, 34, 111, 10, 3, .9, '#b5c4d9')
  tile(ctx, 46, 111, 8, 3, .9, '#b5c4d9')
  hit(57, 56, 111, 34, 'right')
  tile(ctx, 92, 111, 8, 3, .9, '#b5c4d9')
  tile(ctx, 102, 111, 10, 3, .9, '#b5c4d9')
  for (const [side, slot, x] of [['left', 58, 56], ['right', 59, 84]]) {
    const press = pose.keys?.get(slot)?.press ?? 0
    if (!paws[side] && press > .025) paws[side] = { x, y: 102, press }
  }
  const mouse = pose.mouse ?? 0
  const mouseX = 16 + (pose.mouseX ?? 0) * mouse * 4
  const mouseY = 103 + (pose.mouseY ?? 0) * mouse * 3
  ellipse(ctx, mouseX, mouseY + 1.5, 9, 11, '#232937')
  ellipse(ctx, mouseX, mouseY + .5, 8, 10, rgb(ctx, mouseX - 8, mouseX + 8, mouseY))
  ellipse(ctx, mouseX, mouseY - .7, 7, 8.1, '#3d4559')
  for (const [index, offset] of [-5.8, .8].entries()) {
    const click = pose.clicks?.[index] ?? 0
    tile(ctx, mouseX + offset, mouseY - 5.8 + click * .7, 5, 6, 1.4, '#eff5fc')
    if (click > 0) {
      ctx.globalAlpha = click
      tile(ctx, mouseX + offset, mouseY - 5.8 + click * .7, 5, 6, 1.4, accent)
      ctx.globalAlpha = 1
    }
  }
  const middle = pose.clicks?.[2] ?? 0
  tile(ctx, mouseX - .9, mouseY - 5.4, 1.8, 4, .65, '#70edff')
  if (middle > 0) {
    ctx.globalAlpha = middle
    tile(ctx, mouseX - 1.1, mouseY - 5.4, 2.2, 4, .65, accent)
    ctx.globalAlpha = 1
  }
  for (const [index, y] of [mouseY - .1, mouseY + 3.4].entries()) {
    const click = pose.clicks?.[index + 3] ?? 0
    tile(ctx, mouseX - 6, y, 2.1, 2.5, .7, '#67758b')
    if (click > 0) {
      ctx.globalAlpha = click
      tile(ctx, mouseX - 6, y, 2.1, 2.5, .7, accent)
      ctx.globalAlpha = 1
    }
  }
  const mousePaw = paws.left ? 'right' : 'left'
  if (mouse > .035 && !paws[mousePaw]) paws[mousePaw] = { x: mouseX, y: mouseY - 1, press: mouse }
  if (pose.sleeping || pose.reduced || pose.carry) return
  for (const [side, paw] of Object.entries(paws)) {
    const shoulder = side === 'left' ? 43 : 72
    const x = shoulder + (paw.x - shoulder) * paw.press
    const y = 80 + (paw.y - 84) * paw.press
    ctx.beginPath()
    ctx.moveTo(shoulder, 77)
    ctx.quadraticCurveTo(shoulder + (x - shoulder) * .68, 85, x, y)
    ctx.strokeStyle = ink
    ctx.lineWidth = 11
    ctx.stroke()
    ctx.strokeStyle = coat.fur
    ctx.lineWidth = 7.8
    ctx.stroke()
    ellipse(ctx, x, y, 5.5, 3.9, coat.bib)
  }
}

function drawKeyBadge(ctx, badge, accent) {
  if (!badge?.opacity) return
  ctx.save()
  ctx.globalAlpha = badge.opacity
  ctx.font = '600 9px "Segoe UI", sans-serif'
  const width = Math.min(104, Math.max(19, Math.ceil(ctx.measureText(badge.label).width) + 12))
  const x = 115 - width
  const y = 9 + badge.offset
  tile(ctx, x, y + 2, width, 16, 5, '#16182788')
  tile(ctx, x, y, width, 16, 5, '#263044')
  tile(ctx, x + 5, y + 13.8, width - 10, 1.2, .6, accent)
  ctx.fillStyle = '#f6f8ff'
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(badge.label, x + width / 2, y + 7.8, width - 7)
  ctx.restore()
}

export function drawAssistantCat(ctx, size, coat, pose = {}) {
  const palette = coats[coat] ?? coats.tuxedo
  const { fur, shade, bib, iris, marks } = palette
  const { sleeping = false, pet = 0, tilt = 0, x = 0, y = 0, carry = 0, blink = false, notification = false, reduced = false, accent = '#635bff' } = pose
  ctx.save()
  ctx.scale(size / 120, size / 120)
  ctx.lineCap = ctx.lineJoin = 'round'
  ctx.save()
  ctx.translate(0, -11)
  const reaction = !sleeping && !reduced ? pose.reaction : undefined
  const strength = reaction?.strength ?? 0
  const waking = reaction?.kind === 'wake' ? strength * Math.sin(reaction.progress * Math.PI * 3) : 0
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

  const tail = sleeping ? 'M89 92C114 100 81 104 70 101' : 'M81 95C99 99 111 84 99 73C94 68 88 73 93 78'
  if (!sleeping) {
    ctx.save()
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
  if (sleeping) { ctx.translate(1, 31); ctx.scale(1.1, .7) }
  fill(ctx, body, fur, true)
  ctx.save()
  ctx.clip(path(body))
  if (marks === 'patches') fill(ctx, 'M67 59Q92 60 91 78Q81 74 77 83Q66 88 61 74Z', '#be7651')
  if (marks === 'stripes') stroke(ctx, 'M81 76L71 80M86 84L76 88', shade, 3.5)
  fill(ctx, 'M33 97Q48 93 44 77L71 75Q64 93 76 102L59 109H36Z', bib)
  ctx.restore()
  if (!sleeping) {
    ctx.save()
    ctx.translate(0, reaction?.kind === 'wave' ? -16 * strength : 0)
    fill(ctx, 'M44 89Q38 93 40 101Q41 105 52 104Q57 103 56 98L55 91', bib, true)
    stroke(ctx, 'M46 101V103', shade, 1.4)
    ctx.restore()
    ctx.save()
    fill(ctx, 'M62 91Q60 96 61 101Q64 106 73 104Q79 103 77 98L74 90', bib, true)
    stroke(ctx, 'M69 101V103', shade, 1.4)
    ctx.restore()
  }
  ctx.restore()

  ctx.save()
  if (sleeping) { ctx.translate(-6, 27); ctx.rotate(.08) }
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
  if (sleeping || blink || pet > .18 || (reaction?.kind === 'wake' && reaction.progress < .18)
      || (reaction?.kind === 'smile' && strength > .16) || (reaction?.kind === 'yawn' && strength > .4)) {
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
  if (reaction?.kind === 'yawn' || reaction?.kind === 'surprise') {
    ellipse(ctx, 58, 66, 3 + 3 * strength, 1 + 5 * strength, ink)
  }
  const whiskers = marks === 'blaze' || marks === 'patches' ? '#e2b9a4' : '#725965'
  stroke(ctx, 'M36 61L22 57M35 65L23 66M80 61L94 57M81 65L93 66', whiskers, 1.6)
  ctx.restore()

  if (sleeping) {
    stroke(ctx, tail, ink, 13)
    stroke(ctx, tail, shade, 8.5)
  }
  if (notification) {
    fill(ctx, 'M93 23H111V36H93Z', accent, true)
    stroke(ctx, 'M95 26L102 31L109 26', '#ffffff', 2.1)
  }
  ctx.restore()
  drawDesk(ctx, pose, palette, accent)
  drawKeyBadge(ctx, pose.keyBadge, accent)
  ctx.restore()
}
