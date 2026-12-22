import assert from 'node:assert/strict';
import test from 'node:test';
import { ROAD_HALF_WIDTH, getEffectiveBikeStats } from '../src/sim/catalog';
import { applyIncomingMeleeHit, createDefaultProfile, createRace, getLocalRacer, stepRace, triggerCrash } from '../src/sim/raceSim';
import { sampleRelativeTrack } from '../src/sim/trackSpline';

const driveInput = {
  throttle: true,
  brake: false,
  steer: 0,
  wheelie: false,
  nitro: false,
  attackLeft: false,
  attackRight: false,
  kick: false,
};

test('wide curved highway spline aligns tangent at refS and sweeps hills/curves ahead', () => {
  assert.ok(ROAD_HALF_WIDTH >= 9.0, 'Highway should be wide (>=18m) for biker combat');
  const atPlayer = sampleRelativeTrack('pacific_coast', 420, 0);
  assert.equal(atPlayer.offsetX, 0);
  assert.equal(atPlayer.offsetY, 0);

  const ahead = sampleRelativeTrack('alpine_ridge', 420, 120);
  assert.ok(Math.abs(ahead.offsetX) > 0.5 || Math.abs(ahead.offsetY) > 0.5);
});

test('countdown transitions to racing and spawns 10 racers with sparse civilian traffic and randomized track features', () => {
  const profile = createDefaultProfile();
  const stats = getEffectiveBikeStats(profile.selectedBike, profile.upgrades);
  const race = createRace(profile, { seed: 42 });
  assert.equal(race.racers.length, 10);
  assert.equal(race.phase, 'countdown');
  assert.ok(race.features.length >= 1, 'Should seed interactive ramps/crates/boosts/oil/barrels ahead');

  let wentGo = false;
  for (let i = 0; i < 80; i++) {
    const evs = stepRace(race, driveInput, stats, 0.04);
    if (evs.some((e) => e.type === 'raceGo')) wentGo = true;
  }
  assert.equal(wentGo, true);
  assert.equal(race.phase, 'racing');
  assert.ok(race.traffic.length >= 1 && race.traffic.length <= 6, 'Traffic should stay sparse');
});

test('crashed rider stays clamped inside highway, lands cleanly on ground, and recovers with zero floating offset', () => {
  const profile = createDefaultProfile();
  const stats = getEffectiveBikeStats(profile.selectedBike, profile.upgrades);
  const race = createRace(profile, { phase: 'racing', seed: 55 });
  race.traffic = [];
  race.features = [];

  const local = getLocalRacer(race);
  local.s = 300;
  local.x = -ROAD_HALF_WIDTH + 1.1; // right near left shoulder!
  local.speedKmh = 210;

  triggerCrash(race, local, -1, []);
  assert.equal(local.crashed, true);

  let maxAbsRiderX = 0;
  let settledOnRoad = false;
  for (let i = 0; i < 40; i++) {
    stepRace(race, driveInput, stats, 0.04);
    if (local.crashed) {
      maxAbsRiderX = Math.max(maxAbsRiderX, Math.abs(local.x + local.riderEjectX));
      if (local.riderEjectY <= 0.25) settledOnRoad = true;
    }
  }

  assert.ok(maxAbsRiderX <= ROAD_HALF_WIDTH, `Ejected rider should stay inside highway deck (got ${maxAbsRiderX})`);
  assert.equal(settledOnRoad, true, 'Ejected rider should fall to road level instead of staying in mid-air');

  // Finish recovery and confirm clean reset
  for (let i = 0; i < 30; i++) stepRace(race, driveInput, stats, 0.04);
  assert.equal(local.crashed, false);
  assert.equal(local.riderEjectX, 0);
  assert.equal(local.riderEjectY, 0);
  assert.equal(local.riderEjectZ, 0);
});

test('stunt ramp launches bike airborne over cars, crate equips weapon, oil causes slip, and barrel detonates', () => {
  const profile = createDefaultProfile();
  const stats = getEffectiveBikeStats(profile.selectedBike, profile.upgrades);
  const race = createRace(profile, { phase: 'racing', seed: 77 });
  race.traffic = [];
  race.features = [
    { id: 1, kind: 'ramp', s: 210, x: 0, width: 3.2, length: 7.2, consumed: false },
    { id: 2, kind: 'crate', s: 260, x: 0, width: 1.6, length: 1.6, consumed: false, rewardWeapon: 'baton' },
    { id: 3, kind: 'oil', s: 295, x: 0, width: 3.4, length: 6.2, consumed: false },
    { id: 4, kind: 'barrel', s: 330, x: 0, width: 1.3, length: 1.3, consumed: false },
  ];
  // Put a car right behind the ramp so airborne bike flies cleanly OVER it!
  race.traffic.push({
    id: 99,
    kind: 'sedan',
    s: 224,
    x: 0,
    lane: 1,
    speedKmh: 0,
    oncoming: false,
    width: 1.92,
    length: 4.5,
    height: 1.48,
    colorHex: 0xffffff,
  });

  const local = getLocalRacer(race);
  local.s = 200;
  local.x = 0;
  local.speedKmh = 185;

  let sawRamp = false;
  let peakAirY = 0;
  let sawCrate = false;
  let sawOil = false;
  let sawBarrel = false;
  let crashedBeforeBarrel = false;

  for (let i = 0; i < 120; i++) {
    const evs = stepRace(race, driveInput, stats, 0.03);
    if (local.airHeightY > peakAirY) peakAirY = local.airHeightY;
    if (evs.some((e) => e.type === 'rampJump' && e.isLocal)) sawRamp = true;
    if (evs.some((e) => e.type === 'cratePickup' && e.isLocal)) sawCrate = true;
    if (evs.some((e) => e.type === 'oilSlip' && e.isLocal)) sawOil = true;
    if (evs.some((e) => e.type === 'barrelBoom' && e.isLocal)) sawBarrel = true;
    if (local.crashed && !sawBarrel) crashedBeforeBarrel = true;
  }

  assert.equal(sawRamp, true);
  assert.ok(peakAirY > 1.8, `Ramp should launch bike high enough to jump a car (got ${peakAirY})`);
  assert.equal(crashedBeforeBarrel, false, 'Airborne bike should clear the car behind the stunt ramp');
  assert.equal(sawCrate, true);
  assert.equal(local.weaponId, 'baton');
  assert.equal(sawOil, true);
  assert.equal(sawBarrel, true);
});

test('Road Rash melee combat steals weapon on counter-hit and pays 2x Nemesis Revenge KO bounty', () => {
  const profile = createDefaultProfile();
  profile.selectedWeapon = 'pipe';
  const stats = getEffectiveBikeStats(profile.selectedBike, profile.upgrades);
  const race = createRace(profile, { phase: 'racing', seed: 101 });
  race.traffic = [];
  race.features = [];

  const local = getLocalRacer(race);
  const rival = race.racers.find((r) => !r.isLocal)!;
  local.s = 200;
  local.x = 0;
  local.speedKmh = 180;
  rival.s = 200.4;
  rival.x = 1.45;
  rival.speedKmh = 180;
  rival.hp = 25;
  rival.weaponId = 'chain';

  // Rival hits player first -> rival becomes NEMESIS!
  applyIncomingMeleeHit(race, rival, local, -1, 'weapon', []);
  assert.equal(rival.isNemesis, true, 'Rival hitting player should be marked Nemesis');

  // Re-close distance after the earlier skirmish so player counter-hits rival mid-windup
  race.hitStopTimer = 0;
  local.knockbackVx = 0;
  local.speedKmh = 180;
  local.x = 0;
  local.s = 200;
  rival.s = 200.4;
  rival.x = 1.45;
  rival.windupSide = -1;
  rival.windupTimer = 0.4;

  let sawHit = false;
  let sawRevengeKo = false;
  let sawSteal = false;
  for (let i = 0; i < 16; i++) {
    const evs = stepRace(race, { ...driveInput, attackRight: i === 0 }, stats, 0.03);
    if (evs.some((e) => e.type === 'meleeHit')) sawHit = true;
    if (evs.some((e) => e.type === 'knockout' && e.isRevenge)) sawRevengeKo = true;
    if (evs.some((e) => e.type === 'weaponStolen')) sawSteal = true;
  }

  assert.equal(sawHit, true);
  assert.equal(sawSteal, true);
  assert.equal(local.weaponId, 'chain');
  assert.equal(sawRevengeKo, true);
  assert.equal(rival.crashed, true);
  assert.equal(local.knockouts, 1);
  assert.equal(local.revengeKos, 1);
  assert.equal(local.nitro, 100);
});

test('crossing finish line awards podium cash, knockout bounty, and revenge KO bonus', () => {
  const profile = createDefaultProfile();
  const stats = getEffectiveBikeStats(profile.selectedBike, profile.upgrades);
  const race = createRace(profile, { phase: 'racing', seed: 7 });
  race.traffic = [];
  race.features = [];

  const local = getLocalRacer(race);
  local.s = race.trackLengthM - 5;
  local.speedKmh = 240;
  local.knockouts = 2;
  local.revengeKos = 1;

  let finished = false;
  for (let i = 0; i < 10; i++) {
    const evs = stepRace(race, driveInput, stats, 0.04);
    if (evs.some((e) => e.type === 'raceFinish')) finished = true;
  }
  assert.equal(finished, true);
  assert.equal(race.phase, 'finished');
  assert.equal(local.rank, 1);
  assert.equal(race.podiumPrize, 2500);
  assert.equal(race.koBonus, 1050);
  assert.equal(race.cashAwarded, 3550);
});
