const idleDelay = 120_000
const petDuration = 850
const clickReactions = ['wink', 'wave', 'hop', 'tilt', 'surprise', 'smile']
const idleReactions = ['stretch', 'yawn', 'tail', 'shake', 'breathe']
const keyFlash = 110
const badgeDuration = 700
const mouseRest = 550
const smoothstep = value => value * value * (3 - 2 * value)

export class AssistantCatMotion {
  constructor(button, draw) {
    this.button = button
    this.draw = draw
    this.pose = { sleeping: false, pet: 0, tilt: 0, x: 0, y: 0, keys: new Map(),
      mouse: 0, mouseX: 0, mouseY: 0, mouseButtons: 0, clicks: [0, 0, 0, 0, 0], notification: false }
    this.target = { x: 0, y: 0 }
    this.clickUntil = this.pose.clicks.map(() => 0)
    this.clickIndex = Math.floor(Math.random() * clickReactions.length)
    this.idleIndex = Math.floor(Math.random() * idleReactions.length)
    this.leave()
  }

  configure(reduced) {
    this.reduced = reduced
    if (reduced) {
      this.stopPaw()
      cancelAnimationFrame(this.frame)
      this.stopBlink()
      this.stopIdle()
      this.pose.x = this.pose.y = this.pose.tilt = this.pose.pet = 0
      this.target = { x: 0, y: 0 }
      this.releaseHead()
      this.pose.carry = 0
    }
    this.draw()
  }

  resume() {
    if (!this.pose.sleeping) { this.queueSleep(); this.queueBlink(); this.queueIdle() }
    this.draw()
  }

  pause() {
    this.stopPaw()
    this.stopBlink()
    this.stopIdle()
    clearTimeout(this.idleTimer)
    clearTimeout(this.petTimer)
    clearTimeout(this.notificationTimer)
    this.releaseHead()
    cancelAnimationFrame(this.frame)
    this.leave()
    this.pose.pet = this.pose.tilt = 0
    this.pose.carry = 0
    this.pose.notification = false
  }

  queueSleep() {
    clearTimeout(this.idleTimer)
    this.idleTimer = setTimeout(() => {
      this.pose.sleeping = true
      this.stopBlink()
      this.stopIdle()
      this.stopPaw()
      this.pose.x = this.pose.y = 0
      this.target = { x: 0, y: 0 }
      this.draw()
    }, idleDelay)
  }

  activity() {
    this.queueSleep()
    if (this.pose.sleeping) {
      this.pose.sleeping = false
      this.queueBlink()
      this.queueIdle()
      if (!this.reduced) this.react('wake', 720)
      else this.draw()
    }
  }

  desktopActivity() {
    if (this.reduced || this.pose.carry || this.headHeld) return
    const asleep = this.pose.sleeping
    this.activity()
    if (!asleep && !this.pose.reaction && !this.pose.mouse && !this.pose.keys.size) this.react('tilt', 620)
  }

  press() {
    const wasSleeping = this.pose.sleeping
    this.activity()
    this.queueIdle()
    if (wasSleeping || this.reduced) return
    this.react(clickReactions[this.clickIndex++ % clickReactions.length], 800)
  }

  stopReaction() {
    cancelAnimationFrame(this.reactionFrame)
    delete this.pose.reaction
  }

  stopIdle() {
    clearTimeout(this.idleReactionTimer)
    this.stopReaction()
  }

  queueIdle() {
    clearTimeout(this.idleReactionTimer)
    if (this.reduced || this.pose.sleeping) return
    this.idleReactionTimer = setTimeout(() => {
      if (!this.pose.carry && !this.pose.keys.size && !this.pose.mouse && !this.pose.pet && !this.pose.reaction) {
        this.react(idleReactions[this.idleIndex++ % idleReactions.length], 1_400)
      }
      this.queueIdle()
    }, 10_000 + Math.random() * 5_000)
  }

  react(kind, duration) {
    this.stopReaction()
    const start = performance.now()
    const animate = now => {
      const progress = Math.min(1, Math.max(0, (now - start) / duration))
      if (progress === 1) this.stopReaction()
      else {
        this.pose.reaction = { kind, progress, strength: Math.sin(progress * Math.PI) }
        this.reactionFrame = requestAnimationFrame(animate)
      }
      this.draw()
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

  drag(direction) {
    if (this.reduced) return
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
    this.queueIdle()
    this.pet(0)
  }

  gaze(x, y, moved, dx = 0, dy = 0) {
    if (this.reduced || (this.pose.sleeping && !moved)) return
    this.target = { x, y }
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
      previous = now
      const approach = (value, target) => Math.abs(value - target) < .012 ? target : value + (target - value) * ease
      const pose = this.pose
      pose.x = approach(pose.x, this.target.x)
      pose.y = approach(pose.y, this.target.y)
      const mouse = pose.mouseButtons || now < this.mouseUntil ? 1 : 0
      pose.mouse = approach(pose.mouse, mouse)
      let updating = pose.mouse !== mouse || Boolean(mouse && !pose.mouseButtons)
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
        if (age >= badgeDuration) delete pose.keyBadge
        else {
          const enter = smoothstep(Math.min(1, age / 120))
          const exit = smoothstep(Math.max(0, (age - 430) / (badgeDuration - 430)))
          pose.keyBadge.opacity = enter * (1 - exit)
          pose.keyBadge.offset = 5 * (1 - enter) - 7 * exit
          updating = true
        }
      }
      for (const [slot, key] of pose.keys) {
        const pressed = key.down || now < key.until ? 1 : 0
        key.press = approach(key.press, pressed)
        if (!key.press && !pressed) pose.keys.delete(slot)
        else if (!key.down || key.press !== pressed) updating = true
      }
      this.draw()
      if (updating || pose.x !== this.target.x || pose.y !== this.target.y) this.deskFrame = requestAnimationFrame(tick)
    }
    this.deskFrame = requestAnimationFrame(tick)
  }

  deskKey(value, label) {
    if (this.reduced || this.pose.carry) return
    if (!value) {
      this.pose.keys.clear()
      delete this.pose.keyBadge
      this.draw()
      return
    }
    const slot = Math.abs(value)
    if (value > 0) {
      this.activity()
      const now = performance.now()
      if (slot !== 60) this.pose.keys.set(slot, { down: true, until: now + keyFlash, press: this.pose.keys.get(slot)?.press ?? 0 })
      if (label) this.pose.keyBadge = { label, started: now, opacity: 0, offset: 5 }
    } else {
      const key = this.pose.keys.get(slot)
      if (!key) return
      key.down = false
    }
    this.queueDesk()
  }

  mouseButtons(buttons) {
    if (this.reduced || this.pose.carry || this.headHeld || (!buttons && this.pose.sleeping)) return
    if (buttons) this.activity()
    const now = performance.now()
    for (let index = 0; index < this.clickUntil.length; index++) {
      if (buttons & (1 << index)) this.clickUntil[index] = now + 90
    }
    this.pose.mouseButtons = buttons
    this.mouseUntil = now + mouseRest
    this.queueDesk()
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
    if (event.buttons || ((x - 58) / 29) ** 2 + ((y - 33) / 25) ** 2 > 1) {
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
    if (((x - 58) / 29) ** 2 + ((y - 33) / 27) ** 2 > 1) return
    this.headHeld = true
    this.pose.mouseButtons = 0
    this.holdTimer = setTimeout(() => this.pet(x < 58 ? -1 : 1), 200)
  }

  releaseHead() {
    clearTimeout(this.holdTimer)
    if (!this.headHeld) return
    this.headHeld = false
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
    const animate = now => {
      const elapsed = Math.max(0, now - start)
      const rise = smoothstep(Math.min(1, elapsed / 145))
      const settle = this.headHeld ? 1 : smoothstep(Math.max(0, Math.min(1, (petDuration - elapsed) / 300)))
      this.pose.pet = (initial * (1 - rise) + rise) * settle
      this.pose.tilt = (initialTilt * (1 - rise) + direction * .12 * rise) * settle
      this.draw()
      if (elapsed < petDuration) this.frame = requestAnimationFrame(animate)
    }
    this.frame = requestAnimationFrame(animate)
  }

  tapPaw(side) {
    const slot = side === 'left' ? 58 : 59
    this.deskKey(slot, '⌨')
    this.deskKey(-slot)
  }

  stopPaw() {
    cancelAnimationFrame(this.deskFrame)
    this.deskFrame = undefined
    this.pose.keys.clear()
    delete this.pose.keyBadge
    this.pose.mouse = this.pose.mouseButtons = 0
    this.pose.mouseX = this.pose.mouseY = 0
    this.mouseTarget = undefined
    this.pose.clicks.fill(0)
    this.clickUntil.fill(0)
    this.mouseUntil = 0
    this.draw()
  }

  notify() {
    clearTimeout(this.notificationTimer)
    this.pose.notification = true
    this.draw()
    this.notificationTimer = setTimeout(() => { this.pose.notification = false; this.draw() }, 2000)
  }
}
