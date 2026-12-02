const idleDelay = 120_000
const petDuration = 850

export class AssistantCatMotion {
  constructor(button, draw) {
    this.button = button
    this.draw = draw
    this.pose = { sleeping: false, pet: 0, tilt: 0, x: 0, y: 0, notification: false }
    this.leave()
  }

  configure(reduced) {
    this.reduced = reduced
    if (reduced) {
      cancelAnimationFrame(this.frame)
      this.pose.x = this.pose.y = this.pose.tilt = this.pose.pet = 0
    }
    this.draw()
  }

  resume() {
    if (!this.pose.sleeping) this.queueSleep()
    this.draw()
  }

  pause() {
    clearTimeout(this.idleTimer)
    clearTimeout(this.petTimer)
    clearTimeout(this.notificationTimer)
    cancelAnimationFrame(this.frame)
    this.leave()
    this.pose.pet = this.pose.tilt = 0
    this.pose.notification = false
  }

  queueSleep() {
    clearTimeout(this.idleTimer)
    this.idleTimer = setTimeout(() => {
      this.pose.sleeping = true
      this.pose.x = this.pose.y = 0
      this.draw()
    }, idleDelay)
  }

  activity() {
    this.queueSleep()
    if (this.pose.sleeping) {
      this.pose.sleeping = false
      this.draw()
    }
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
    this.activity()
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

  notify() {
    clearTimeout(this.notificationTimer)
    this.pose.notification = true
    this.draw()
    this.notificationTimer = setTimeout(() => { this.pose.notification = false; this.draw() }, 2000)
  }
}
