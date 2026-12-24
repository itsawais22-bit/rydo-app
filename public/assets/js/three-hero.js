// The hero's "characteristic thing": an abstract night road, seen as if
// from a moving vehicle, with streaks of light representing other traffic.
// It's the one deliberate 3D/motion moment on the site — everywhere else
// (the dashboards) stays calm and functional on purpose.
import * as THREE from '/assets/vendor/three.module.js';

export function initRydoHero(canvas) {
  const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const scene = new THREE.Scene();
  scene.fog = new THREE.FogExp2(0x070b1a, 0.045);

  const camera = new THREE.PerspectiveCamera(55, canvas.clientWidth / canvas.clientHeight, 0.1, 120);
  camera.position.set(0, 2.4, 7);
  camera.lookAt(0, 0.4, -24);

  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));

  function resize() {
    const w = canvas.clientWidth, h = canvas.clientHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  resize();
  window.addEventListener('resize', resize);

  // --- Road grid -----------------------------------------------------
  const gridGroup = new THREE.Group();
  const laneMaterial = new THREE.LineBasicMaterial({ color: 0x1b2548, transparent: true, opacity: 0.55 });
  const centerMaterial = new THREE.LineBasicMaterial({ color: 0x2f6fed, transparent: true, opacity: 0.5 });

  // Lane lines running into the distance
  const roadWidth = 11;
  const laneCount = 5;
  for (let i = 0; i <= laneCount; i++) {
    const x = -roadWidth / 2 + (roadWidth / laneCount) * i;
    const isCenter = i === Math.floor(laneCount / 2);
    const points = [new THREE.Vector3(x, 0, 6), new THREE.Vector3(x, 0, -90)];
    const geom = new THREE.BufferGeometry().setFromPoints(points);
    gridGroup.add(new THREE.Line(geom, isCenter ? centerMaterial : laneMaterial));
  }
  // Cross-ties for a sense of forward speed
  const tiePositions = [];
  for (let z = 6; z > -90; z -= 3) tiePositions.push(z);
  const tieGeoms = tiePositions.map((z) => {
    const pts = [new THREE.Vector3(-roadWidth / 2, 0, z), new THREE.Vector3(roadWidth / 2, 0, z)];
    return new THREE.BufferGeometry().setFromPoints(pts);
  });
  const ties = tieGeoms.map((g) => new THREE.Line(g, laneMaterial));
  ties.forEach((t) => gridGroup.add(t));
  scene.add(gridGroup);

  // --- Streaking traffic light-trails ---------------------------------
  function makeStreakField(count, color, lengthZ, speedRange, lane) {
    const geometry = new THREE.BoxGeometry(0.045, 0.045, lengthZ);
    const material = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.85, blending: THREE.AdditiveBlending, depthWrite: false });
    const mesh = new THREE.InstancedMesh(geometry, material, count);
    const dummy = new THREE.Object3D();
    const state = [];
    for (let i = 0; i < count; i++) {
      const s = {
        x: lane === 'left' ? -(1 + Math.random() * roadWidth * 0.4) : 1 + Math.random() * roadWidth * 0.4,
        y: 0.12 + Math.random() * 0.5,
        z: -Math.random() * 90,
        speed: speedRange[0] + Math.random() * (speedRange[1] - speedRange[0]),
      };
      state.push(s);
      dummy.position.set(s.x, s.y, s.z);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    }
    return { mesh, state, dummy };
  }

  // Oncoming traffic (cyan, moving toward camera) and ride traffic (blue, same direction)
  const oncoming = makeStreakField(26, 0x2fe6d6, 1.6, [14, 24], 'left');
  const sameDirection = makeStreakField(18, 0x6fa0ff, 1.1, [9, 16], 'right');
  scene.add(oncoming.mesh, sameDirection.mesh);

  function updateStreaks(field, direction, delta) {
    const { mesh, state, dummy } = field;
    for (let i = 0; i < state.length; i++) {
      const s = state[i];
      s.z += direction * s.speed * delta;
      if (direction > 0 && s.z > 8) s.z = -90;
      if (direction < 0 && s.z < -90) s.z = 8;
      dummy.position.set(s.x, s.y, s.z);
      dummy.updateMatrix();
      mesh.setMatrixAt(i, dummy.matrix);
    }
    mesh.instanceMatrix.needsUpdate = true;
  }

  // --- Subtle parallax toward the cursor (a living scene, not a looped GIF) ---
  let targetX = 0, targetY = 2.4;
  window.addEventListener('pointermove', (e) => {
    const nx = (e.clientX / window.innerWidth) * 2 - 1;
    const ny = (e.clientY / window.innerHeight) * 2 - 1;
    targetX = nx * 1.2;
    targetY = 2.4 - ny * 0.4;
  });

  let last = performance.now();
  function animate(now) {
    requestAnimationFrame(animate);
    if (document.hidden) return;
    const delta = Math.min(0.05, (now - last) / 1000);
    last = now;

    if (!prefersReducedMotion) {
      updateStreaks(oncoming, 1, delta);
      updateStreaks(sameDirection, -1, delta);
      camera.position.x += (targetX - camera.position.x) * 0.02;
      camera.position.y += (targetY - camera.position.y) * 0.02;
      camera.lookAt(0, 0.4, -24);
    }
    renderer.render(scene, camera);
  }
  requestAnimationFrame(animate);
}
