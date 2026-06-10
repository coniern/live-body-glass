# Live Body Glass

Browser-side real-time "body invisibility" demo that turns a person into refracted living glass.

## Stack

- p5.js 1.9 for the main canvas and composition
- MediaPipe Hands for pinch gesture detection
- MediaPipe Selfie Segmentation for the body mask
- MediaPipe camera_utils for webcam control
- Raw WebGL + GLSL for screen-space refraction, chromatic aberration, glow, and ripple transitions

## Controls

- `Capture Plate`: save an empty-scene background plate from the live camera
- `Switch Camera`: toggle front/back camera
- `Use Captured Plate`: restore the captured live background after using an uploaded world
- `Upload World`: use an image or video as the refracted world behind the body
- Sliders: body glass, glow spread, edge glow, opacity

## Run

Serve the folder on `localhost` so camera access works in a secure context:

```sh
cd /Users/mac/Desktop/live-body-glass
python3 -m http.server 4173
```

Then open `http://127.0.0.1:4173`.

## Gesture

1. Step out of frame and capture the plate.
2. Step back in front of the camera.
3. Pinch thumb and index finger to cloak.
4. Release to restore.
