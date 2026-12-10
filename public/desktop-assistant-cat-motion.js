const idleDelay = 30_000
const petDuration = 850
const clickReactions = ['wink', 'wave', 'hop', 'tilt', 'surprise', 'smile', 'sniff', 'knead', 'groom']
const idleReactions = ['stretch', 'yawn', 'tail', 'shake', 'breathe', 'look-around', 'groom']
const keyFlash = 110
const badgeDuration = 700
const mouseRest = 550
const smoothstep = value => value * value * (3 - 2 * value)
export const catSceneScale = .23
export const catSceneTop = 8
const scenePoint = (x, y) => ({ x: 60 + (x - 400) * catSceneScale, y: catSceneTop + y * catSceneScale })
export const catMouseRest = { x: 20, y: 100 }
const headCenter = scenePoint(400, 194)
const shoulders = { left: scenePoint(334, 278), right: scenePoint(466, 278) }
export const catRestPaws = { left: { x: 44.5, y: 86 }, right: { x: 75.5, y: 86 } }
const newPaws = () => ({
  left: { ...catRestPaws.left, reach: 0, grip: 0, lift: 0 },
  right: { ...catRestPaws.right, reach: 0, grip: 0, lift: 0 },
})

// The slot is the physical location reported by the desktop preload.
const keys = new Map()
const addKey = (slot, x, y, width, side = 'right', height = 2.9) => {
  const keyWidth = width * .9
  const keyHeight = height * .9
  // Rotate the key bounds around the keyboard’s center in screen coordinates.
  keys.set(slot, {
    slot, x: 142 - (33 + (x - 32) * .9) - keyWidth, y: 201 - (89 + (y - 90) * .9) - keyHeight,
    width: keyWidth, height: keyHeight, side: side === 'left' ? 'right' : 'left',
  })
}
for (const [row, columns] of [14, 14, 13, 13].entries()) {
  for (let column = 0; column < columns; column++) {
    addKey(row * 14 + column + 1, 34 + column * 4.25 + row * .55, 95 + row * 3.55, 3.55,
      column <= (row === 3 ? 6 : 5) ? 'left' : 'right')
  }
}
addKey(57, 51.5, 111, 22, 'right')
for (let column = 0; column < 13; column++) {
  addKey(61 + column, 34 + column * 4.4, 90.8, 3.55, column < 7 ? 'left' : 'right', 2.4)
}
for (const [index, x] of [34, 40, 46, 74.5, 80, 85.5, 91].entries()) {
  addKey(74 + index, x, 111, index === 6 ? 3.5 : 4.8, index < 3 ? 'left' : 'right')
}
for (let index = 0; index < 9; index++) {
  addKey(81 + index, 95 + index % 3 * 2.85, 91 + Math.floor(index / 3) * 3.3, 2.3, 'right', 2.4)
}
addKey(90, 97.85, 107.7, 2.3)
for (let index = 0; index < 3; index++) addKey(91 + index, 95 + index * 2.85, 111, 2.3)
const numberPad = [
  [94, 95, 96, 97],
  [98, 99, 100, 101],
  [102, 103, 104, 111],
  [105, 106, 107, 108],
  [109, 0, 110, 0],
]
for (const [row, slots] of numberPad.entries()) {
  for (const [column, slot] of slots.entries()) {
    if (slot) addKey(slot, 104.4 + column * 3.18, 91 + row * 4.85, slot === 109 ? 5.8 : 2.65,
      'right', slot === 108 ? 7.1 : 3.5)
  }
}
addKey(112, 91.5, 90.8, 2.9, 'right', 2.4)
addKey(113, 91.2, 106.4, 2.7)
const aliases = new Map([[114, 110]])
for (let slot = 115; slot <= 126; slot++) aliases.set(slot, slot - 53)

export const catKeyboard = [...keys.values()]
export const catKeySlot = slot => aliases.get(slot) ?? slot
export const catMouse = pose => ({
  x: catMouseRest.x + (pose.mouseX ?? 0) * (pose.mouse ?? 0) * 2.3,
  y: catMouseRest.y + (pose.mouseY ?? 0) * (pose.mouse ?? 0) * 1.5,
})

export function catBodyTransform(pose) {
  const lean = pose.bodyLean ?? 0
  const shear = -lean * .25
  const compression = (pose.bodyDip ?? 0) * .10
  const floorY = catSceneTop + 337 * catSceneScale
  return { shear, heightScale: 1 - compression, offsetX: lean * 2 - shear * floorY, offsetY: compression * floorY }
}

export function catArm(side, paw, pose = {}) {
  const left = side === 'left'
  const wrist = { x: paw.x, y: paw.y - (3.3 - paw.grip) - paw.lift }
  const shoulder = { ...shoulders[side] }
  // Let the shoulder roll forward for the outermost keys.
  shoulder.x += Math.max(-3, Math.min(3, (wrist.x - shoulder.x) * .20))
  shoulder.y += paw.grip * 3 + Math.min(2, Math.max(0, (wrist.y - 96) * .17))
  const { shear, heightScale, offsetX, offsetY } = catBodyTransform(pose)
  shoulder.x += shear * shoulder.y + offsetX
  shoulder.y = heightScale * shoulder.y + offsetY
  const dx = wrist.x - shoulder.x
  const dy = wrist.y - shoulder.y
  const distance = Math.max(1, Math.hypot(dx, dy))
  const upper = Math.max(6 - paw.grip, distance * .50 + .5)
  const lower = Math.max(7 - paw.grip, distance * .52 + .5)
  const along = (upper * upper - lower * lower + distance * distance) / (2 * distance)
  const bend = Math.sqrt(Math.max(0, upper * upper - along * along)) * (left ? 1 : -1)
  const elbow = {
    x: shoulder.x + (along * dx - bend * dy) / distance,
    y: shoulder.y + (along * dy + bend * dx) / distance,
  }
  const angle = Math.atan2(elbow.x - wrist.x, Math.max(3, wrist.y - elbow.y))
  return { shoulder, elbow, wrist, angle: angle * (1 - paw.grip * .65) }
}

export class AssistantCatMotion {
  constructor(button, draw) {
    this.button = button
    this.draw = draw
    this.pose = { sleeping: false, pet: 0, tilt: 0, x: 0, y: 0, keys: new Map(),
      paws: newPaws(), mouse: 0, mouseX: 0, mouseY: 0, mouseButtons: 0, rgbHue: 0, near: 0, scroll: 0, daydream: 0,
      bodyLean: 0, bodyDip: 0, curl: 0, tailSway: 0,
      clicks: [0, 0, 0, 0, 0], notification: false }
    this.target = { x: 0, y: 0 }
    this.nearTarget = 0
    this.lastActivity = performance.now()
    this.rgbUntil = 0
    this.clickUntil = this.pose.clicks.map(() => 0)
    this.clickIndex = Math.floor(Math.random() * clickReactions.length)
    this.idleIndex = Math.floor(Math.random() * idleReactions.length)
    this.leave()
  }

  configure(reduced) {
    this.reduced = reduced
    if (reduced) {
      if (this.pose.reaction?.kind === 'sleep') this.pose.sleeping = true
      this.pose.curl = Number(this.pose.sleeping)
      this.stopPaw()
      cancelAnimationFrame(this.frame)
      this.stopBlink()
      this.stopIdle()
      this.stopTail()
      this.pose.x = this.pose.y = this.pose.tilt = this.pose.pet = 0
      this.pose.near = this.nearTarget = 0
      this.target = { x: 0, y: 0 }
      this.releaseHead()
      this.pose.carry = 0
    }
    this.draw()
  }

  resume() {
    if (!this.pose.sleeping) { this.queueSleep(); this.queueBlink(); this.queueIdle(); this.startTail() }
    this.draw()
  }

  pause() {
    this.releaseHead()
    this.stopPaw()
    this.stopBlink()
    this.stopIdle()
    this.stopTail()
    clearTimeout(this.idleTimer)
    clearTimeout(this.petTimer)
    clearTimeout(this.notificationTimer)
    cancelAnimationFrame(this.frame)
    this.leave()
    this.pose.pet = this.pose.tilt = 0
    this.pose.carry = 0
    this.pose.notification = false
    this.pose.curl = Number(this.pose.sleeping)
  }

  queueSleep() {
    clearTimeout(this.idleTimer)
    this.idleTimer = setTimeout(() => {
      if (this.pose.carry || this.headHeld || this.pose.mouseButtons) {
        this.queueSleep()
        return
      }
      this.stopBlink()
      this.stopIdle()
      this.stopPaw()
      this.pose.x = this.pose.y = 0
      this.target = { x: 0, y: 0 }
      const sleep = () => {
        this.pose.sleeping = true
        this.pose.curl = 1
        this.stopTail()
        this.draw()
      }
      if (this.reduced) sleep()
      else this.react('sleep', 1_600, sleep)
    }, idleDelay)
  }

  activity() {
    this.lastActivity = performance.now()
    this.pose.daydream = 0
    this.queueSleep()
    if (!this.reduced) {
      this.rgbUntil = performance.now() + 900
      this.queueDesk()
    }
    if (this.pose.sleeping || this.pose.reaction?.kind === 'sleep') {
      this.pose.sleeping = false
      this.queueBlink()
      this.queueIdle()
      if (!this.reduced) this.react('wake', 720)
      else {
        this.pose.curl = 0
        this.draw()
      }
    }
    this.startTail()
  }

  desktopActivity() {
    if (this.reduced || this.pose.carry || this.headHeld) return
    const asleep = this.pose.sleeping
    this.activity()
    if (!asleep && !this.pose.reaction && !this.pose.mouse && !this.pose.keys.size) this.react('tilt', 620)
  }

  press() {
    this.activity()
    this.queueIdle()
    if (this.pose.reaction?.kind === 'wake' || this.reduced) return
    this.react(clickReactions[this.clickIndex++ % clickReactions.length], 800)
  }

  stopReaction() {
    cancelAnimationFrame(this.reactionFrame)
    delete this.pose.reaction
  }

  stopIdle() {
    clearTimeout(this.idleReactionTimer)
    this.stopReaction()
    this.pose.daydream = 0
  }

  queueIdle() {
    clearTimeout(this.idleReactionTimer)
    if (this.reduced || this.pose.sleeping) return
    this.idleReactionTimer = setTimeout(() => {
      if (!this.pose.carry && !this.headHeld && !this.pose.keys.size && !this.pose.mouse &&
          !this.pose.pet && !this.pose.reaction && performance.now() >= this.rgbUntil) {
        if (performance.now() - this.lastActivity >= 17_000) {
          this.pose.daydream = 1
          this.draw()
        } else this.react(idleReactions[this.idleIndex++ % idleReactions.length], 1_400)
      }
      this.queueIdle()
    }, 10_000 + Math.random() * 5_000)
  }

  react(kind, duration, complete) {
    this.stopReaction()
    const start = performance.now()
    const initialCurl = this.pose.curl
    this.pose.reaction = { kind, progress: 0, strength: 0 }
    const animate = now => {
      const progress = Math.min(1, Math.max(0, (now - start) / duration))
      if (kind === 'sleep') this.pose.curl = smoothstep(Math.max(0, (progress - .42) / .58))
      else if (initialCurl) this.pose.curl = initialCurl * (1 - smoothstep(progress))
      if (progress === 1) this.stopReaction()
      else {
        this.pose.reaction = { kind, progress, strength: Math.sin(progress * Math.PI) }
        this.reactionFrame = requestAnimationFrame(animate)
      }
      if (progress === 1 && complete) complete()
      else this.draw()
    }
    this.reactionFrame = requestAnimationFrame(animate)
  }

  stopBlink() {
    clearTimeout(this.blinkTimer)
    this.blinkTimer = undefined
    this.pose.blink = false
  }

  queueBlink() {
    if (this.reduced || this.pose.sleeping || this.blinkTimer !== undefined) return
    this.blinkTimer = setTimeout(() => {
      this.pose.blink = true
      this.draw()
      this.blinkTimer = setTimeout(() => {
        this.stopBlink()
        this.draw()
        this.queueBlink()
      }, 130)
    }, 3_500 + Math.random() * 2_500)
  }

  startTail() {
    if (this.reduced || this.pose.sleeping || this.tailTimer !== undefined) return
    const start = performance.now()
    const tick = () => {
      const seconds = (performance.now() - start) / 1000
      this.pose.tailSway = Math.sin(seconds * 2.15) * Math.min(1, seconds * 2) * .85
      this.draw()
      this.tailTimer = setTimeout(tick, 42)
    }
    this.tailTimer = setTimeout(tick, 42)
  }

  stopTail() {
    clearTimeout(this.tailTimer)
    this.tailTimer = undefined
    this.pose.tailSway = 0
  }

  drag(direction) {
    if (this.reduced) return
    this.activity()
    this.stopReaction()
    this.stopPaw()
    this.releaseHead()
    this.leave()
    this.pose.carry = direction || .01
    this.draw()
  }

  release() {
    if (!this.pose.carry) return
    this.pose.carry = 0
    this.activity()
    this.queueIdle()
    this.pet(0)
  }

  gaze(x, y, moved, dx = 0, dy = 0, near = 0) {
    if (this.reduced || (this.pose.sleeping && !moved)) return
    this.target = { x, y }
    this.nearTarget = near
    if (moved && !this.pose.carry && !this.headHeld) {
      const now = performance.now()
      this.mouseUntil = now + mouseRest
      this.mouseTarget = { x: dx, y: dy, until: now + 110 }
      this.activity()
    }
    this.queueDesk()
  }

  queueDesk() {
    if (this.deskFrame !== undefined) return
    let previous = performance.now()
    const tick = now => {
      this.deskFrame = undefined
      const elapsed = Math.max(1, Math.min(50, now - previous))
      const ease = 1 - Math.exp(-elapsed / 36)
      const reachEase = 1 - Math.exp(-elapsed / 24)
      const bodyEase = 1 - Math.exp(-elapsed / 64)
      previous = now
      const approach = (value, target, factor = ease) => Math.abs(value - target) < .012 ? target : value + (target - value) * factor
      const pose = this.pose
      const previousMouse = catMouse(pose)
      pose.x = approach(pose.x, this.target.x)
      pose.y = approach(pose.y, this.target.y)
      pose.near = approach(pose.near, this.nearTarget)
      const mouse = pose.mouseButtons || now < this.mouseUntil ? 1 : 0
      pose.mouse = approach(pose.mouse, mouse)
      let updating = pose.mouse !== mouse || Boolean(mouse && !pose.mouseButtons)
      if (this.scrollStart !== undefined) {
        const progress = Math.min(1, (now - this.scrollStart) / 240)
        pose.scroll = this.scrollDirection * Math.sin(Math.PI * progress)
        if (progress < 1) updating = true
        else {
          pose.scroll = 0
          this.scrollStart = undefined
        }
      }
      if (now < this.rgbUntil) {
        pose.rgbHue = (pose.rgbHue + elapsed * .12) % 360
        updating = true
      }
      const moving = this.mouseTarget && now < this.mouseTarget.until
      const targetX = moving ? this.mouseTarget.x : 0
      const targetY = moving ? this.mouseTarget.y : 0
      pose.mouseX = approach(pose.mouseX, targetX)
      pose.mouseY = approach(pose.mouseY, targetY)
      if (moving || pose.mouseX !== targetX || pose.mouseY !== targetY) updating = true
      for (let index = 0; index < pose.clicks.length; index++) {
        const held = Boolean(pose.mouseButtons & (1 << index))
        const target = held || now < this.clickUntil[index] ? 1 : 0
        pose.clicks[index] = approach(pose.clicks[index], target)
        if (pose.clicks[index] !== target || (target && !held)) updating = true
      }
      if (pose.keyBadge) {
        const age = Math.max(0, now - pose.keyBadge.started)
        const remaining = pose.keyBadge.expires - now
        if (remaining <= 0) delete pose.keyBadge
        else {
          const enter = smoothstep(Math.min(1, age / 85))
          const exit = smoothstep(Math.max(0, 1 - remaining / 270))
          pose.keyBadge.opacity = (.86 + .14 * enter) * (1 - exit)
          pose.keyBadge.offset = 3 * (1 - enter) - 6 * exit
          updating = true
        }
      }
      for (const [slot, key] of pose.keys) {
        const pressed = key.down || now < key.until ? 1 : 0
        key.press = approach(key.press, pressed)
        if (!key.press && !pressed) pose.keys.delete(slot)
        else if (!key.down || key.press !== pressed) updating = true
      }
      const targets = {}
      for (const [slot, key] of pose.keys) {
        if (!key.down && now >= key.until) continue
        const cap = keys.get(catKeySlot(slot))
        if (cap) targets[pose.mouse > 0 ? 'right' : cap.side] = {
          x: cap.x + cap.width / 2, y: cap.y + cap.height / 2 + key.press, reach: 1, key: true, press: key.press,
        }
        else if (slot === 58 || slot === 59) {
          targets[pose.mouse > 0 || slot === 59 ? 'right' : 'left'] = { x: slot === 58 ? 45 : 80, y: 101, reach: 1 }
        }
      }
      const typingTarget = targets.right ?? targets.left
      const typingLean = typingTarget ? Math.max(-.34, Math.min(.34, (typingTarget.x - 58) / 72)) : 0
      const mouseLean = -.82 + pose.mouseX * .10
      const lean = typingLean * (1 - pose.mouse) + mouseLean * pose.mouse
      const dip = (typingTarget ? .30 + (typingTarget.press ?? 0) * .18 : 0)
        * (1 - pose.mouse) + (.62 + pose.clicks[0] * .25) * pose.mouse
      pose.bodyLean = approach(pose.bodyLean, lean, bodyEase)
      pose.bodyDip = approach(pose.bodyDip, dip, bodyEase)
      if (pose.bodyLean !== lean || pose.bodyDip !== dip) updating = true
      const mousePosition = catMouse(pose)
      if (pose.mouse > 0) {
        // Screen-left is the right paw on the cat facing the viewer.
        targets.left = { x: mousePosition.x + 2, y: mousePosition.y - 1, reach: pose.mouse, grip: pose.mouse }
      }
      for (const [side, paw] of Object.entries(pose.paws)) {
        const target = targets[side] ?? { ...catRestPaws[side], reach: 0 }
        if (target.grip) {
          paw.x += (mousePosition.x - previousMouse.x) * paw.grip
          paw.y += (mousePosition.y - previousMouse.y) * paw.grip
        }
        const lift = target.key ? Math.min(3.5, Math.abs(target.x - paw.x) * .42) : 0
        paw.x = approach(paw.x, target.x, reachEase)
        paw.y = approach(paw.y, target.y, reachEase)
        paw.reach = approach(paw.reach, target.reach)
        paw.grip = approach(paw.grip, target.grip ?? 0, reachEase)
        paw.lift = approach(paw.lift, lift, reachEase)
        if (paw.x !== target.x || paw.y !== target.y || paw.reach !== target.reach
          || paw.grip !== (target.grip ?? 0) || paw.lift) updating = true
      }
      this.draw()
      if (updating || pose.x !== this.target.x || pose.y !== this.target.y || pose.near !== this.nearTarget) this.deskFrame = requestAnimationFrame(tick)
    }
    this.deskFrame = requestAnimationFrame(tick)
  }

  deskKey(value, label) {
    if (this.pose.carry) return
    if (this.reduced) {
      if (value > 0 && label) {
        this.activity()
        clearTimeout(this.badgeTimer)
        this.pose.keyBadge = { label, opacity: 1, offset: 0 }
        this.draw()
        this.badgeTimer = setTimeout(() => {
          delete this.pose.keyBadge
          this.draw()
        }, badgeDuration)
      }
      return
    }
    if (!value) {
      this.pose.keys.clear()
      this.queueDesk()
      return
    }
    const slot = Math.abs(value)
    if (value > 0) {
      this.activity()
      const now = performance.now()
      if (slot !== 60) {
        const press = this.pose.keys.get(slot)?.press ?? 0
        this.pose.keys.delete(slot)
        this.pose.keys.set(slot, { down: true, until: now + keyFlash, press })
      }
      if (label) {
        const badge = this.pose.keyBadge
        if (badge?.label === label && now < badge.expires) badge.expires = now + badgeDuration
        else this.pose.keyBadge = { label, started: now, expires: now + badgeDuration, opacity: .86, offset: 3 }
        this.draw()
      }
    } else {
      const key = this.pose.keys.get(slot)
      if (!key) return
      key.down = false
    }
    this.queueDesk()
  }

  mouseButtons(buttons) {
    if (this.reduced || this.pose.carry || this.headHeld || (!buttons && this.pose.sleeping)) return
    if (buttons || this.pose.mouseButtons) this.activity()
    const now = performance.now()
    for (let index = 0; index < this.clickUntil.length; index++) {
      if (buttons & (1 << index)) this.clickUntil[index] = now + 90
    }
    this.pose.mouseButtons = buttons
    this.mouseUntil = now + mouseRest
    this.queueDesk()
  }

  scrollWheel(direction) {
    if (this.reduced || this.pose.carry || this.headHeld) return
    this.activity()
    this.scrollStart = performance.now()
    this.scrollDirection = direction
    this.mouseUntil = this.scrollStart + mouseRest
  }

  leave() {
    this.previousPoint = undefined
    this.strokeDistance = 0
  }

  pointer(event) {
    if (this.pose.sleeping || this.pose.carry) return
    const rect = this.button.getBoundingClientRect()
    const x = (event.clientX - rect.left) * 120 / rect.width
    const y = (event.clientY - rect.top) * 120 / rect.height
    if (event.buttons || ((x - headCenter.x) / 22) ** 2 + ((y - headCenter.y) / 19) ** 2 > 1) {
      this.leave()
      return
    }
    if (this.previousPoint) {
      const dx = x - this.previousPoint.x
      this.strokeDistance += Math.hypot(dx, y - this.previousPoint.y)
      if (this.strokeDistance >= 12) {
        this.strokeDistance = 0
        this.pet(Math.sign(dx))
      }
    }
    this.previousPoint = { x, y }
  }

  pressHead(event) {
    const rect = this.button.getBoundingClientRect()
    const x = (event.clientX - rect.left) * 120 / rect.width
    const y = (event.clientY - rect.top) * 120 / rect.height
    if (((x - headCenter.x) / 22) ** 2 + ((y - headCenter.y) / 19) ** 2 > 1) return
    this.activity()
    this.headHeld = true
    this.pose.mouseButtons = 0
    this.holdTimer = setTimeout(() => this.pet(x < 58 ? -1 : 1), 200)
  }

  releaseHead() {
    clearTimeout(this.holdTimer)
    if (!this.headHeld) return
    this.headHeld = false
    this.activity()
    if (this.pose.pet) this.pet(0)
  }

  pet(direction) {
    this.stopReaction()
    clearTimeout(this.petTimer)
    cancelAnimationFrame(this.frame)
    if (this.reduced) {
      this.pose.pet = 1
      this.draw()
      this.petTimer = setTimeout(() => { this.pose.pet = 0; this.draw() }, petDuration)
      return
    }
    const start = performance.now()
    const initial = this.pose.pet
    const initialTilt = this.pose.tilt
    const initialCurl = this.pose.curl
    const animate = now => {
      const elapsed = Math.max(0, now - start)
      const rise = smoothstep(Math.min(1, elapsed / 145))
      const settle = this.headHeld ? 1 : smoothstep(Math.max(0, Math.min(1, (petDuration - elapsed) / 300)))
      this.pose.pet = (initial * (1 - rise) + rise) * settle
      this.pose.tilt = (initialTilt * (1 - rise) + direction * .12 * rise) * settle
      this.pose.curl = initialCurl * (1 - smoothstep(Math.min(1, elapsed / 420)))
      this.draw()
      if (elapsed < petDuration) this.frame = requestAnimationFrame(animate)
    }
    this.frame = requestAnimationFrame(animate)
  }

  tapPaw(side) {
    const slot = side === 'left' ? 58 : 59
    this.deskKey(slot)
    this.deskKey(-slot)
  }

  stopPaw() {
    clearTimeout(this.badgeTimer)
    cancelAnimationFrame(this.deskFrame)
    this.deskFrame = undefined
    this.pose.keys.clear()
    this.pose.paws = newPaws()
    delete this.pose.keyBadge
    this.pose.mouse = this.pose.mouseButtons = 0
    this.pose.mouseX = this.pose.mouseY = 0
    this.pose.bodyLean = this.pose.bodyDip = 0
    this.pose.scroll = 0
    this.scrollStart = undefined
    this.mouseTarget = undefined
    this.pose.clicks.fill(0)
    this.clickUntil.fill(0)
    this.mouseUntil = 0
    this.rgbUntil = 0
    this.draw()
  }

  notify() {
    clearTimeout(this.notificationTimer)
    this.pose.notification = true
    this.draw()
    this.notificationTimer = setTimeout(() => { this.pose.notification = false; this.draw() }, 2000)
  }
}
