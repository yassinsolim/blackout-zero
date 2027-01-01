import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { guessQuality, QUALITY, QualityGovernor, type QualityProfile, type QualitySetting } from './quality';

/** The WebGL canvas: sizing, quality and the two-layer draw (world, then weapon). */
export class Screen {
  readonly renderer: THREE.WebGLRenderer;
  readonly camera = new THREE.PerspectiveCamera(68, 1, 0.05, 260);
  readonly gpu: string;
  private readonly governor: QualityGovernor;
  private auto = true;
  private composer: EffectComposer | null = null;
  private worldPass: RenderPass | null = null;
  private viewPass: RenderPass | null = null;
  /** Called after the preset changes. */
  onQuality: (q: QualityProfile) => void = () => {};

  constructor(
    canvas: HTMLCanvasElement,
    private readonly overlay: { scene: THREE.Scene; camera: THREE.PerspectiveCamera; resize(aspect: number): void },
  ) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance', stencil: false });
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.12;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.autoClear = false;
    this.renderer.info.autoReset = false;
    const gl = this.renderer.getContext();
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    this.gpu = String(gl.getParameter(ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
    this.governor = new QualityGovernor(guessQuality(this.gpu, matchMedia('(pointer: coarse)').matches));
    addEventListener('resize', () => this.resize());
  }

  get level(): string {
    return this.governor.level;
  }

  get scale(): number {
    return this.governor.scale;
  }

  get profile(): QualityProfile {
    return QUALITY[this.governor.level];
  }

  /** Height of the drawing buffer in real pixels. */
  get pixelHeight(): number {
    return this.renderer.domElement.height;
  }

  setQuality(q: QualitySetting): void {
    this.auto = q === 'auto';
    this.governor.level = q === 'auto' ? guessQuality(this.gpu, matchMedia('(pointer: coarse)').matches) : q;
    this.governor.scale = 1;
    this.apply();
  }

  private apply(): void {
    const { post } = this.profile;
    if (post && !this.composer) this.buildComposer();
    else if (!post && this.composer) {
      for (const p of this.composer.passes) p.dispose();
      this.composer.dispose();
      this.composer = this.worldPass = this.viewPass = null;
    }
    this.resize();
    this.onQuality(this.profile);
  }

  private buildComposer(): void {
    const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType, samples: 4 });
    const composer = new EffectComposer(this.renderer, target);
    this.worldPass = new RenderPass(this.overlay.scene, this.camera);
    this.viewPass = new RenderPass(this.overlay.scene, this.overlay.camera);
    this.viewPass.clear = false;
    this.viewPass.clearDepth = true;
    composer.addPass(this.worldPass);
    composer.addPass(this.viewPass);
    composer.addPass(new UnrealBloomPass(new THREE.Vector2(256, 256), 0.32, 0.5, 1));
    composer.addPass(new OutputPass());
    this.composer = composer;
  }

  /** Feeds real frame times to the governor when quality is automatic. */
  pace(dt: number): void {
    if (!this.auto) return;
    const before = this.governor.level;
    if (!this.governor.sample(dt)) return;
    if (before !== this.governor.level) this.apply();
    else this.resize();
  }

  resize(): void {
    const ratio = Math.min(devicePixelRatio, this.profile.pixelRatioCap) * this.governor.scale;
    this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(innerWidth, innerHeight, false);
    if (this.composer) {
      this.composer.setPixelRatio(ratio);
      this.composer.setSize(innerWidth, innerHeight);
    }
    const aspect = innerWidth / Math.max(1, innerHeight);
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
    this.overlay.resize(aspect);
  }

  render(scene: THREE.Scene, withWeapon: boolean): void {
    const { renderer } = this;
    renderer.info.reset();
    if (this.composer) {
      this.worldPass!.scene = scene;
      this.viewPass!.enabled = withWeapon;
      this.composer.render();
      return;
    }
    renderer.clear();
    renderer.render(scene, this.camera);
    if (!withWeapon) return;
    renderer.clearDepth();
    renderer.render(this.overlay.scene, this.overlay.camera);
  }
}
