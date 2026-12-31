// The golden crown of whoever has scored the most on the court.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { mat } from '../kit.js';
import { CROWNS } from '../hq/ranking.js';

const TIPS = 6, R = 0.125, LOW = 0.045, HIGH = 0.13; // person units: radius, height between tips and height of a tip

let geo;
function shape() {
  if (geo) return geo;
  // a band whose top edge goes up and down
  const band = new THREE.CylinderGeometry(R * 1.12, R, 1, TIPS * 2, 1, true), p = band.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const n = i % (TIPS * 2 + 1); // the top row comes first, and its last point is the first one again
    p.setY(i, i > TIPS * 2 ? 0 : n % 2 ? LOW : HIGH);
  }
  const balls = Array.from({ length: TIPS }, (_, k) => {
    const a = (k / TIPS) * Math.PI * 2;
    return new THREE.SphereGeometry(0.018, 6, 4).translate(Math.sin(a) * R * 1.12, HIGH, Math.cos(a) * R * 1.12);
  });
  geo = mergeGeometries([band, ...balls]);
  geo.computeVertexNormals();
  return geo;
}

export const makeCrown = () => new THREE.Mesh(shape(), mat(CROWNS[1], { side: THREE.DoubleSide, roughness: 0.35, metalness: 0.35, emissive: CROWNS[1], emissiveIntensity: 0.35 }));
