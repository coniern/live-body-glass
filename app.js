(function () {
  const canvasShell = document.getElementById('canvas-shell')
  const inputVideo = document.getElementById('input-video')
  const uploadedVideo = document.getElementById('uploaded-video')
  const toastEl = document.getElementById('toast')
  const plateStatusEl = document.getElementById('plate-status')
  const gestureStatusEl = document.getElementById('gesture-status')
  const cloakStatusEl = document.getElementById('cloak-status')
  const cameraStatusEl = document.getElementById('camera-status')

  const bodyGlassInput = document.getElementById('body-glass')
  const glowSpreadInput = document.getElementById('glow-spread')
  const edgeGlowInput = document.getElementById('edge-glow')
  const opacityInput = document.getElementById('opacity')

  const bodyGlassValueEl = document.getElementById('body-glass-value')
  const glowSpreadValueEl = document.getElementById('glow-spread-value')
  const edgeGlowValueEl = document.getElementById('edge-glow-value')
  const opacityValueEl = document.getElementById('opacity-value')

  const state = {
    facingMode: 'user',
    cameraReady: false,
    cameraLabel: 'front camera',
    hasCapturedPlate: false,
    activePlateSource: 'captured',
    bodyGlass: Number(bodyGlassInput.value),
    glowSpread: Number(glowSpreadInput.value),
    edgeGlow: Number(edgeGlowInput.value),
    opacity: Number(opacityInput.value) / 100,
    pinchLatched: false,
    handVisible: false,
    pinchPoint: { x: 0.5, y: 0.5 },
    cloakMix: 0,
    cloakTarget: 0,
    lastTime: performance.now(),
    ripple: {
      active: false,
      x: 0.5,
      y: 0.5,
      age: 999,
      mix: 0,
    },
    uploadedImage: null,
    uploadedVideoReady: false,
  }

  const resources = {
    latestSegmentationMask: null,
    lastSegmentationTime: 0,
    camera: null,
    selfieSegmentation: null,
    hands: null,
    isProcessingFrame: false,
    toastTimer: null,
    canvas2d: {
      rawMask: document.createElement('canvas'),
      smoothMask: document.createElement('canvas'),
      capturedPlate: document.createElement('canvas'),
      plateRender: document.createElement('canvas'),
    },
    gl: null,
    glCanvas: document.createElement('canvas'),
    shaderProgram: null,
    shaderLocations: null,
    textures: null,
    quadBuffer: null,
  }

  const shaderSource = {
    vertex: `
      attribute vec2 aPosition;
      varying vec2 vUv;
      void main() {
        vUv = aPosition * 0.5 + 0.5;
        gl_Position = vec4(aPosition, 0.0, 1.0);
      }
    `,
    fragment: `
      precision mediump float;

      varying vec2 vUv;

      uniform sampler2D uPlate;
      uniform sampler2D uMask;
      uniform vec2 uResolution;
      uniform float uTime;
      uniform float uStrength;
      uniform float uGlowSpread;
      uniform float uEdgeGlow;
      uniform float uOpacity;
      uniform vec2 uRippleCenter;
      uniform float uRippleAge;
      uniform float uRippleMix;

      float hash(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
      }

      float valueNoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        f = f * f * (3.0 - 2.0 * f);

        float a = hash(i);
        float b = hash(i + vec2(1.0, 0.0));
        float c = hash(i + vec2(0.0, 1.0));
        float d = hash(i + vec2(1.0, 1.0));

        return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
      }

      float maskAt(vec2 uv) {
        return texture2D(uMask, clamp(uv, 0.001, 0.999)).r;
      }

      void main() {
        vec2 px = 1.0 / uResolution;

        float maskRaw = maskAt(vUv);
        float mask = smoothstep(0.15, 0.82, maskRaw);

        float gx = maskAt(vUv + vec2(px.x, 0.0)) - maskAt(vUv - vec2(px.x, 0.0));
        float gy = maskAt(vUv + vec2(0.0, px.y)) - maskAt(vUv - vec2(0.0, px.y));
        vec2 grad = vec2(gx, gy);

        float edge = pow(clamp(length(grad) * (16.0 + uGlowSpread * 0.85), 0.0, 1.0), 1.35);
        float fresnel = smoothstep(0.015, 0.62, edge);

        float noise = valueNoise(vUv * 7.4 + vec2(uTime * 0.18, uTime * 0.11));
        float flowX = valueNoise(vUv * 8.1 + vec2(uTime * 0.14, -uTime * 0.08)) - 0.5;
        float flowY = valueNoise(vUv * 6.9 + vec2(-uTime * 0.1, uTime * 0.16)) - 0.5;
        vec2 flow = vec2(flowX, flowY);

        float wave = sin((vUv.y + noise * 0.22) * 24.0 - uTime * 2.05);
        vec2 normal = normalize(grad + flow * 0.08 + vec2(0.0001));

        float ripple = 0.0;
        if (uRippleMix > 0.001) {
          float dist = distance(vUv, uRippleCenter);
          float ring = sin(dist * 96.0 - uRippleAge * 19.0);
          ripple = ring * exp(-dist * 12.5) * exp(-uRippleAge * 1.65) * uRippleMix;
        }

        float refraction = (uStrength * 0.00095) * (0.7 + wave * 0.22 + noise * 0.34);
        vec2 offset = (normal * refraction + flow * 0.0045 + normal * ripple * 0.016) * (0.35 + maskRaw);
        float aberration = (0.0009 + edge * 0.0028) * (0.38 + uStrength * 0.035);

        vec2 rUv = clamp(vUv + offset + normal * aberration, 0.002, 0.998);
        vec2 gUv = clamp(vUv + offset, 0.002, 0.998);
        vec2 bUv = clamp(vUv + offset - normal * aberration, 0.002, 0.998);

        vec3 plate;
        plate.r = texture2D(uPlate, rUv).r;
        plate.g = texture2D(uPlate, gUv).g;
        plate.b = texture2D(uPlate, bUv).b;

        vec3 glowColor = mix(vec3(0.46, 0.78, 1.0), vec3(0.98, 0.66, 0.9), 0.55 + 0.45 * wave);
        plate += glowColor * fresnel * uEdgeGlow * (0.34 + ripple * 0.7);
        plate += glowColor * (noise - 0.45) * 0.06;
        plate += vec3(1.0) * edge * 0.045;

        float alpha = max(mask * uOpacity, fresnel * uEdgeGlow * 0.18);
        alpha = clamp(alpha, 0.0, 1.0);

        gl_FragColor = vec4(plate, alpha);
      }
    `,
  }

  function showToast(message) {
    toastEl.textContent = message
    toastEl.classList.add('toast--visible')
    window.clearTimeout(resources.toastTimer)
    resources.toastTimer = window.setTimeout(() => {
      toastEl.classList.remove('toast--visible')
    }, 2600)
  }

  function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value))
  }

  function lerp(start, end, amount) {
    return start + (end - start) * amount
  }

  function updateSliderLabels() {
    bodyGlassValueEl.textContent = String(state.bodyGlass)
    glowSpreadValueEl.textContent = String(state.glowSpread)
    edgeGlowValueEl.textContent = String(state.edgeGlow)
    opacityValueEl.textContent = `${Math.round(state.opacity * 100)}%`
  }

  function updateStatusPanel() {
    if (state.activePlateSource === 'upload-image') {
      plateStatusEl.textContent = 'Uploaded image world'
    } else if (state.activePlateSource === 'upload-video') {
      plateStatusEl.textContent = 'Uploaded video world'
    } else if (state.hasCapturedPlate) {
      plateStatusEl.textContent = 'Captured live plate'
    } else {
      plateStatusEl.textContent = 'Waiting for capture'
    }

    if (!state.handVisible) {
      gestureStatusEl.textContent = 'Open hand'
    } else if (state.pinchLatched) {
      gestureStatusEl.textContent = 'Pinched · cloaking'
    } else {
      gestureStatusEl.textContent = 'Hand tracked'
    }

    cloakStatusEl.textContent = `${Math.round(state.cloakMix * 100)}%`
    cameraStatusEl.textContent = state.cameraReady
      ? `Camera ready · ${state.cameraLabel}`
      : 'Starting camera...'
  }

  function getSourceDimensions(source) {
    return {
      width:
        source.videoWidth ||
        source.naturalWidth ||
        source.width ||
        source.canvasWidth ||
        0,
      height:
        source.videoHeight ||
        source.naturalHeight ||
        source.height ||
        source.canvasHeight ||
        0,
    }
  }

  function drawSourceCover(ctx, source, width, height, mirror) {
    const dimensions = getSourceDimensions(source)
    if (!dimensions.width || !dimensions.height) {
      return
    }

    const scale = Math.max(width / dimensions.width, height / dimensions.height)
    const renderWidth = dimensions.width * scale
    const renderHeight = dimensions.height * scale
    const dx = (width - renderWidth) * 0.5
    const dy = (height - renderHeight) * 0.5

    ctx.save()
    ctx.clearRect(0, 0, width, height)
    ctx.imageSmoothingEnabled = true

    if (mirror) {
      ctx.translate(width, 0)
      ctx.scale(-1, 1)
    }

    ctx.drawImage(source, dx, dy, renderWidth, renderHeight)
    ctx.restore()
  }

  function shouldMirror() {
    return state.facingMode === 'user'
  }

  function resizeBuffers(width, height) {
    Object.values(resources.canvas2d).forEach((canvas) => {
      canvas.width = width
      canvas.height = height
    })

    resources.glCanvas.width = width
    resources.glCanvas.height = height

    if (resources.gl) {
      resources.gl.viewport(0, 0, width, height)
    }
  }

  function createTexture(gl) {
    const texture = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D, texture)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    return texture
  }

  function compileShader(gl, type, source) {
    const shader = gl.createShader(type)
    gl.shaderSource(shader, source)
    gl.compileShader(shader)

    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      throw new Error(gl.getShaderInfoLog(shader) || 'Shader compile failed')
    }

    return shader
  }

  function initWebGL() {
    const gl = resources.glCanvas.getContext('webgl', {
      alpha: true,
      premultipliedAlpha: false,
    })

    if (!gl) {
      showToast('WebGL is not available in this browser.')
      return
    }

    const vertexShader = compileShader(gl, gl.VERTEX_SHADER, shaderSource.vertex)
    const fragmentShader = compileShader(gl, gl.FRAGMENT_SHADER, shaderSource.fragment)
    const program = gl.createProgram()
    gl.attachShader(program, vertexShader)
    gl.attachShader(program, fragmentShader)
    gl.linkProgram(program)

    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      throw new Error(gl.getProgramInfoLog(program) || 'Program link failed')
    }

    const quadBuffer = gl.createBuffer()
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuffer)
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([
        -1, -1,
         1, -1,
        -1,  1,
        -1,  1,
         1, -1,
         1,  1,
      ]),
      gl.STATIC_DRAW,
    )

    const textures = {
      plate: createTexture(gl),
      mask: createTexture(gl),
    }

    resources.gl = gl
    resources.shaderProgram = program
    resources.shaderLocations = {
      position: gl.getAttribLocation(program, 'aPosition'),
      plate: gl.getUniformLocation(program, 'uPlate'),
      mask: gl.getUniformLocation(program, 'uMask'),
      resolution: gl.getUniformLocation(program, 'uResolution'),
      time: gl.getUniformLocation(program, 'uTime'),
      strength: gl.getUniformLocation(program, 'uStrength'),
      glowSpread: gl.getUniformLocation(program, 'uGlowSpread'),
      edgeGlow: gl.getUniformLocation(program, 'uEdgeGlow'),
      opacity: gl.getUniformLocation(program, 'uOpacity'),
      rippleCenter: gl.getUniformLocation(program, 'uRippleCenter'),
      rippleAge: gl.getUniformLocation(program, 'uRippleAge'),
      rippleMix: gl.getUniformLocation(program, 'uRippleMix'),
    }
    resources.textures = textures
    resources.quadBuffer = quadBuffer

    gl.useProgram(program)
    gl.bindBuffer(gl.ARRAY_BUFFER, quadBuffer)
    gl.enableVertexAttribArray(resources.shaderLocations.position)
    gl.vertexAttribPointer(resources.shaderLocations.position, 2, gl.FLOAT, false, 0, 0)
    gl.uniform1i(resources.shaderLocations.plate, 0)
    gl.uniform1i(resources.shaderLocations.mask, 1)
    gl.clearColor(0, 0, 0, 0)
  }

  function updateTexture(gl, texture, source, unit) {
    if (!source) {
      return
    }

    gl.activeTexture(unit)
    gl.bindTexture(gl.TEXTURE_2D, texture)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source)
  }

  function updateSmoothMask(width, height) {
    if (!resources.latestSegmentationMask) {
      return
    }

    const rawCtx = resources.canvas2d.rawMask.getContext('2d')
    const smoothCtx = resources.canvas2d.smoothMask.getContext('2d')

    drawSourceCover(rawCtx, resources.latestSegmentationMask, width, height, shouldMirror())

    smoothCtx.clearRect(0, 0, width, height)
    smoothCtx.save()
    smoothCtx.filter = `contrast(190%) brightness(112%) blur(${clamp(state.glowSpread * 0.52, 6, 26)}px)`
    smoothCtx.drawImage(resources.canvas2d.rawMask, 0, 0, width, height)
    smoothCtx.restore()

    smoothCtx.save()
    smoothCtx.globalAlpha = 0.64
    smoothCtx.filter = 'blur(4px)'
    smoothCtx.drawImage(resources.canvas2d.rawMask, 0, 0, width, height)
    smoothCtx.restore()
  }

  function updatePlateRender(width, height) {
    const plateCtx = resources.canvas2d.plateRender.getContext('2d')
    const sourceType = state.activePlateSource

    if (sourceType === 'upload-image' && state.uploadedImage) {
      drawSourceCover(plateCtx, state.uploadedImage, width, height, false)
      return true
    }

    if (sourceType === 'upload-video' && state.uploadedVideoReady) {
      drawSourceCover(plateCtx, uploadedVideo, width, height, false)
      return true
    }

    if (state.hasCapturedPlate) {
      drawSourceCover(
        plateCtx,
        resources.canvas2d.capturedPlate,
        width,
        height,
        false,
      )
      return true
    }

    return false
  }

  function renderGlass(now, width, height) {
    const gl = resources.gl
    if (!gl || !resources.shaderProgram) {
      return
    }

    const plateReady = updatePlateRender(width, height)
    if (!plateReady) {
      gl.clear(gl.COLOR_BUFFER_BIT)
      return
    }

    updateSmoothMask(width, height)

    gl.viewport(0, 0, width, height)
    gl.clear(gl.COLOR_BUFFER_BIT)
    gl.useProgram(resources.shaderProgram)

    updateTexture(gl, resources.textures.plate, resources.canvas2d.plateRender, gl.TEXTURE0)
    updateTexture(gl, resources.textures.mask, resources.canvas2d.smoothMask, gl.TEXTURE1)

    gl.uniform2f(resources.shaderLocations.resolution, width, height)
    gl.uniform1f(resources.shaderLocations.time, now * 0.001)
    gl.uniform1f(resources.shaderLocations.strength, state.bodyGlass)
    gl.uniform1f(resources.shaderLocations.glowSpread, state.glowSpread)
    gl.uniform1f(resources.shaderLocations.edgeGlow, state.edgeGlow / 100)
    gl.uniform1f(resources.shaderLocations.opacity, state.opacity)
    gl.uniform2f(resources.shaderLocations.rippleCenter, state.ripple.x, state.ripple.y)
    gl.uniform1f(resources.shaderLocations.rippleAge, state.ripple.age)
    gl.uniform1f(resources.shaderLocations.rippleMix, state.ripple.mix)

    gl.drawArrays(gl.TRIANGLES, 0, 6)
  }

  function capturePlate() {
    if (!state.cameraReady || inputVideo.readyState < 2) {
      showToast('Wait for the camera to finish starting before capturing the plate.')
      return
    }

    const { width, height } = resources.canvas2d.capturedPlate
    const plateCtx = resources.canvas2d.capturedPlate.getContext('2d')
    drawSourceCover(plateCtx, inputVideo, width, height, shouldMirror())

    state.hasCapturedPlate = true
    state.activePlateSource = 'captured'
    updateStatusPanel()
    showToast('Background plate captured. Step back into frame and pinch to cloak.')
  }

  function triggerRipple(x, y) {
    state.ripple.active = true
    state.ripple.x = clamp(x, 0, 1)
    state.ripple.y = clamp(y, 0, 1)
    state.ripple.age = 0
    state.ripple.mix = 1
  }

  function handlePinchStart() {
    if (
      !state.hasCapturedPlate &&
      state.activePlateSource !== 'upload-image' &&
      state.activePlateSource !== 'upload-video'
    ) {
      showToast('Capture or upload a background world before cloaking.')
      return
    }

    state.pinchLatched = true
    state.cloakTarget = 1
    triggerRipple(state.pinchPoint.x, state.pinchPoint.y)
  }

  function handlePinchEnd() {
    state.pinchLatched = false
    state.cloakTarget = 0
    triggerRipple(state.pinchPoint.x, state.pinchPoint.y)
  }

  function updateGestureFromHands(results) {
    if (!results.multiHandLandmarks || !results.multiHandLandmarks.length) {
      state.handVisible = false
      if (state.pinchLatched) {
        handlePinchEnd()
      }
      updateStatusPanel()
      return
    }

    const landmarks = results.multiHandLandmarks[0]
    const thumbTip = landmarks[4]
    const indexTip = landmarks[8]
    const indexMcp = landmarks[5]
    const pinkyMcp = landmarks[17]

    const dx = thumbTip.x - indexTip.x
    const dy = thumbTip.y - indexTip.y
    const palmDx = indexMcp.x - pinkyMcp.x
    const palmDy = indexMcp.y - pinkyMcp.y
    const pinchDistance = Math.hypot(dx, dy)
    const palmWidth = Math.max(Math.hypot(palmDx, palmDy), 0.001)
    const pinchRatio = pinchDistance / palmWidth

    const x = (thumbTip.x + indexTip.x) * 0.5
    const y = (thumbTip.y + indexTip.y) * 0.5

    state.handVisible = true
    state.pinchPoint.x = shouldMirror() ? 1 - x : x
    state.pinchPoint.y = y

    if (!state.pinchLatched && pinchRatio < 0.42) {
      handlePinchStart()
    } else if (state.pinchLatched && pinchRatio > 0.58) {
      handlePinchEnd()
    }

    updateStatusPanel()
  }

  async function restartCamera() {
    if (resources.camera && typeof resources.camera.stop === 'function') {
      resources.camera.stop()
    }

    if (inputVideo.srcObject) {
      inputVideo.srcObject.getTracks().forEach((track) => track.stop())
    }

    state.cameraReady = false
    updateStatusPanel()

    resources.camera = new Camera(inputVideo, {
      facingMode: state.facingMode,
      width: 960,
      height: 540,
      onFrame: async () => {
        if (resources.isProcessingFrame) {
          return
        }

        resources.isProcessingFrame = true

        try {
          await resources.selfieSegmentation.send({ image: inputVideo })
          await resources.hands.send({ image: inputVideo })
        } finally {
          resources.isProcessingFrame = false
        }
      },
    })

    await resources.camera.start()
    state.cameraReady = true
    state.cameraLabel = state.facingMode === 'user' ? 'front camera' : 'rear camera'
    updateStatusPanel()
    showToast(`Switched to the ${state.cameraLabel}.`)
  }

  async function initMediaPipe() {
    resources.selfieSegmentation = new SelfieSegmentation({
      locateFile: (file) =>
        `https://cdn.jsdelivr.net/npm/@mediapipe/selfie_segmentation/${file}`,
    })

    resources.selfieSegmentation.setOptions({
      modelSelection: 1,
    })

    resources.selfieSegmentation.onResults((results) => {
      resources.latestSegmentationMask = results.segmentationMask
      resources.lastSegmentationTime = performance.now()
    })

    resources.hands = new Hands({
      locateFile: (file) =>
        `https://cdn.jsdelivr.net/npm/@mediapipe/hands/${file}`,
    })

    resources.hands.setOptions({
      maxNumHands: 1,
      modelComplexity: 1,
      minDetectionConfidence: 0.62,
      minTrackingConfidence: 0.58,
      selfieMode: shouldMirror(),
    })

    resources.hands.onResults(updateGestureFromHands)

    await restartCamera()
  }

  function bindUI() {
    document.getElementById('capture-plate').addEventListener('click', capturePlate)

    document.getElementById('switch-camera').addEventListener('click', async () => {
      state.facingMode = state.facingMode === 'user' ? 'environment' : 'user'

      if (resources.hands) {
        resources.hands.setOptions({
          selfieMode: shouldMirror(),
        })
      }

      try {
        await restartCamera()
      } catch (error) {
        console.error(error)
        showToast('Unable to switch camera on this device.')
      }
    })

    document.getElementById('use-captured').addEventListener('click', () => {
      if (!state.hasCapturedPlate) {
        showToast('Capture a live plate first.')
        return
      }

      state.activePlateSource = 'captured'
      updateStatusPanel()
      showToast('Restored the captured live plate.')
    })

    document.getElementById('upload-world').addEventListener('change', (event) => {
      const file = event.target.files && event.target.files[0]
      if (!file) {
        return
      }

      if (file.type.startsWith('image/')) {
        const image = new Image()
        image.onload = () => {
          state.uploadedImage = image
          state.activePlateSource = 'upload-image'
          state.uploadedVideoReady = false
          uploadedVideo.pause()
          uploadedVideo.removeAttribute('src')
          uploadedVideo.load()
          updateStatusPanel()
          showToast('Uploaded image world loaded.')
        }
        image.src = URL.createObjectURL(file)
        return
      }

      if (file.type.startsWith('video/')) {
        uploadedVideo.src = URL.createObjectURL(file)
        uploadedVideo.onloadeddata = async () => {
          try {
            await uploadedVideo.play()
          } catch (error) {
            console.error(error)
          }

          state.activePlateSource = 'upload-video'
          state.uploadedVideoReady = true
          state.uploadedImage = null
          updateStatusPanel()
          showToast('Uploaded video world loaded.')
        }
      }
    })

    bodyGlassInput.addEventListener('input', () => {
      state.bodyGlass = Number(bodyGlassInput.value)
      updateSliderLabels()
    })

    glowSpreadInput.addEventListener('input', () => {
      state.glowSpread = Number(glowSpreadInput.value)
      updateSliderLabels()
    })

    edgeGlowInput.addEventListener('input', () => {
      state.edgeGlow = Number(edgeGlowInput.value)
      updateSliderLabels()
    })

    opacityInput.addEventListener('input', () => {
      state.opacity = Number(opacityInput.value) / 100
      updateSliderLabels()
    })

    updateSliderLabels()
  }

  function drawOnboarding(p) {
    const gradient = p.drawingContext.createLinearGradient(0, 0, 0, p.height)
    gradient.addColorStop(0, 'rgba(6, 14, 28, 0.85)')
    gradient.addColorStop(1, 'rgba(4, 8, 18, 0.98)')
    p.drawingContext.fillStyle = gradient
    p.drawingContext.fillRect(0, 0, p.width, p.height)

    p.noStroke()
    p.fill(255, 255, 255, 208)
    p.textAlign(p.CENTER, p.CENTER)
    p.textFont('Avenir Next')
    p.textSize(Math.min(54, p.width * 0.055))
    p.text('Live Body Glass', p.width * 0.5, p.height * 0.44)
    p.fill(191, 210, 234, 214)
    p.textSize(Math.min(20, p.width * 0.022))
    p.text(
      'Allow camera access, capture the empty plate, then pinch to cloak.',
      p.width * 0.5,
      p.height * 0.51,
    )
  }

  function drawPinchReticle(p) {
    if (!state.handVisible) {
      return
    }

    const x = state.pinchPoint.x * p.width
    const y = state.pinchPoint.y * p.height
    const pulse = 18 + Math.sin(performance.now() * 0.01) * 3

    p.push()
    p.noFill()
    p.strokeWeight(2)
    p.stroke(state.pinchLatched ? '#76f2bf' : '#9dd6ff')
    p.circle(x, y, pulse)
    p.strokeWeight(1)
    p.stroke(255, 255, 255, 180)
    p.circle(x, y, pulse + 10)
    p.pop()
  }

  function drawHints(p) {
    if (
      state.hasCapturedPlate ||
      state.activePlateSource === 'upload-image' ||
      state.activePlateSource === 'upload-video'
    ) {
      return
    }

    p.push()
    p.textAlign(p.LEFT, p.TOP)
    p.textFont('Avenir Next')
    p.noStroke()
    p.fill(255, 255, 255, 230)
    p.textSize(Math.min(22, p.width * 0.022))
    p.text('Step 1', 28, 28)
    p.fill(203, 220, 244, 214)
    p.textSize(Math.min(16, p.width * 0.016))
    p.text(
      'Step out of frame and capture a clean background plate.\nYou can also upload an image or video as the hidden world.',
      28,
      60,
    )
    p.pop()
  }

  function createSketch() {
    new p5((p) => {
      p.setup = () => {
        const canvas = p.createCanvas(window.innerWidth, window.innerHeight)
        canvas.parent(canvasShell)
        p.pixelDensity(1)
        p.noStroke()
        resizeBuffers(p.width, p.height)
      }

      p.windowResized = () => {
        p.resizeCanvas(window.innerWidth, window.innerHeight)
        resizeBuffers(p.width, p.height)
      }

      p.draw = () => {
        const now = performance.now()
        const delta = clamp((now - state.lastTime) / 1000, 0, 0.05)
        state.lastTime = now

        state.cloakMix = lerp(state.cloakMix, state.cloakTarget, state.cloakTarget > state.cloakMix ? 0.12 : 0.08)

        if (state.ripple.active) {
          state.ripple.age += delta
          state.ripple.mix = clamp(1 - state.ripple.age / 1.15, 0, 1)
          if (state.ripple.mix <= 0.01) {
            state.ripple.active = false
          }
        }

        if (!state.cameraReady || inputVideo.readyState < 2) {
          drawOnboarding(p)
          updateStatusPanel()
          return
        }

        drawSourceCover(p.drawingContext, inputVideo, p.width, p.height, shouldMirror())
        renderGlass(now, p.width, p.height)

        if (state.cloakMix > 0.01) {
          p.drawingContext.save()
          p.drawingContext.globalAlpha = state.cloakMix
          p.drawingContext.drawImage(resources.glCanvas, 0, 0, p.width, p.height)
          p.drawingContext.restore()
        }

        drawPinchReticle(p)
        drawHints(p)
        updateStatusPanel()
      }
    })
  }

  async function init() {
    bindUI()
    initWebGL()
    createSketch()

    try {
      await initMediaPipe()
      showToast('Camera ready. Capture the empty plate to start cloaking.')
    } catch (error) {
      console.error(error)
      cameraStatusEl.textContent = 'Camera unavailable'
      showToast('Unable to access the camera. Check permissions and reload.')
    }
  }

  init()
})()
