const idleDelay = 120_000
const petDuration = 850
const clickReactions = ['wink', 'wave', 'hop', 'tilt', 'surprise', 'smile']
const idleReactions = ['stretch', 'yawn', 'tail', 'shake', 'breathe']

export class AssistantCatMotion {
  constructor(button, draw) {
    this.button = button
    this.draw = draw
    this.pose = { sleeping: false, pet: 0, tilt: 0, x: 0, y: 0, notification: false }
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
      this.pose.x = this.pose.y = 0
      this.draw()
    }, idleDelay)
  }

  activity() {
    this.queueSleep()
    if (this.pose.sleeping) {
      this.pose.sleeping = false
      this.queueBlink()
      this.queueIdle()
      this.draw()
    }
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
      if (!this.pose.carry && !this.pose.paw && !this.pose.pet && !this.pose.reaction) {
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

  gaze(x, y) {
    if (this.reduced || this.pose.sleeping || (this.pose.x === x && this.pose.y === y)) return
    this.pose.x = x
    this.pose.y = y
    this.draw()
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
    if (event.buttons || ((x - 58) / 29) ** 2 + ((y - 44) / 25) ** 2 > 1) {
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
      const rise = Math.min(1, elapsed / 120)
      const settle = Math.max(0, Math.min(1, (petDuration - elapsed) / 260))
      this.pose.pet = (initial * (1 - rise) + rise) * settle
      this.pose.tilt = (initialTilt * (1 - rise) + direction * .12 * rise) * settle
      this.draw()
      if (elapsed < petDuration) this.frame = requestAnimationFrame(animate)
    }
    this.frame = requestAnimationFrame(animate)
  }

  tapPaw(side) {
    if (this.reduced || this.pose.paw || this.pose.sleeping || this.pose.carry) return
    const start = performance.now()
    const animate = now => {
      const progress = Math.min(1, (now - start) / 210)
      if (progress >= 1) { this.stopPaw(); return }
      this.pose.paw = { side, lift: Math.sin(progress * Math.PI) * 9 }
      this.draw()
      this.pawFrame = requestAnimationFrame(animate)
    }
    this.pose.paw = { side, lift: 0 }
    this.pawFrame = requestAnimationFrame(animate)
  }

  stopPaw() {
    if (!this.pose.paw) return
    cancelAnimationFrame(this.pawFrame)
    delete this.pose.paw
    this.draw()
  }

  notify() {
    clearTimeout(this.notificationTimer)
    this.pose.notification = true
    this.draw()
    this.notificationTimer = setTimeout(() => { this.pose.notification = false; this.draw() }, 2000)
  }
}
