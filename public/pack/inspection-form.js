/* Work equipment inspection: the equipment list, the checks and the rules. Used by the client's page and by the server. */
(function (root) {
  'use strict';
  var FIT = 'Fit for use', DEFECTIVE = 'Defective, removed from use', NONE = 'No action required';
  // Checks as on the CAB NW inspection, plus the petrol and ladder checks from the N Clarke one.
  var CHECKS = [
    { id: 'casing', t: 'Casing and handles sound, no cracks or damage' },
    { id: 'cable', t: 'Cable, plug and connectors undamaged, no taped repairs' },
    { id: 'switch', t: 'On/off switch and trigger work correctly, no lock-on faults' },
    { id: 'guards', t: 'Guards fitted, secure and correctly adjusted' },
    { id: 'blade', t: 'Blade, bit or disc correct for the job, in good condition and secure' },
    { id: 'pat', t: 'PAT label present and in date (mains tools)' },
    { id: 'v110', t: '110V plug and transformer in good condition (mains tools)' },
    { id: 'battery', t: 'Battery undamaged and not swollen, charger in good condition (cordless tools)' },
    { id: 'fuel', t: 'Fuel tank, cap and lines sound with no leaks (petrol equipment)' },
    { id: 'dust', t: 'Dust extraction or water suppression fitted and working where required' },
    { id: 'ladder', t: 'Stiles, treads, feet and locking bars sound (step ladders and hop ups)' },
    { id: 'running', t: 'Runs correctly with no unusual noise or vibration' },
    { id: 'stored', t: 'Stored correctly, clean and ready for use' }
  ];
  var MAINS = ['cable', 'pat', 'v110'];
  // For each type, the checks that cannot apply. The page marks them N/A to start with, and they can be changed.
  var power = ['fuel', 'ladder'];
  var TYPES = [
    { t: 'Angle grinder', na: power }, { t: 'Circular saw', na: power }, { t: 'Chop or mitre saw', na: power },
    { t: 'Jigsaw or reciprocating saw', na: power }, { t: 'Drill or SDS drill (mains)', na: power.concat('battery') },
    { t: 'Drill or driver (cordless)', na: power.concat(MAINS) }, { t: 'Breaker', na: power }, { t: 'Nail gun', na: ['ladder'] },
    { t: 'Sander, planer or router', na: power }, { t: 'Dust extractor or vacuum', na: power.concat('guards', 'blade') },
    { t: 'Mixer', na: ['ladder'] }, { t: 'Cut-off saw (petrol)', na: MAINS.concat('battery', 'ladder') },
    { t: 'Transformer or extension lead', na: power.concat('guards', 'blade', 'battery', 'dust') },
    { t: 'Step ladder or hop up', na: MAINS.concat('casing', 'switch', 'guards', 'blade', 'battery', 'fuel', 'dust', 'running') },
    { t: 'Hand tools set', na: MAINS.concat('switch', 'battery', 'fuel', 'dust', 'ladder', 'running') },
    { t: 'Other', na: [] }
  ];
  var ACTIONS = [NONE, 'Tagged out and quarantined', 'Sent for repair', 'Scrapped and replaced', 'Reported to supervisor'];
  var DECLARATION = 'I confirm that I have inspected this equipment and that the record above is accurate. Any item found defective has been removed from use.';

  // What is wrong with one item, in words for the person filling it in, or '' when it is complete.
  function problem(it) {
    if (!it.type || !TYPES.some(function (x) { return x.t === it.type; })) return 'Select the type of equipment.';
    if (!it.make) return 'Enter the make, model and ID or serial number.';
    var vals = CHECKS.map(function (c) { return (it.checks || {})[c.id]; });
    if (vals.some(function (v) { return ['Pass', 'Defect', 'N/A'].indexOf(v) < 0; })) return 'Mark every check as Pass, Defect or N/A.';
    if (vals.every(function (v) { return v === 'N/A'; })) return 'At least one check has to apply to this item.';
    if ([FIT, DEFECTIVE].indexOf(it.result) < 0) return 'Select the result.';
    if (ACTIONS.indexOf(it.action) < 0) return 'Select the action taken.';
    if (vals.indexOf('Defect') >= 0 && it.result === FIT) return 'A check is marked Defect, so the result cannot be fit for use.';
    if (it.result === DEFECTIVE && !it.defects) return 'Describe the defect.';
    if (it.result === DEFECTIVE && it.action === NONE) return 'Select the action taken for the defective item.';
    return '';
  }
  var api = { FIT: FIT, DEFECTIVE: DEFECTIVE, NONE: NONE, CHECKS: CHECKS, TYPES: TYPES, ACTIONS: ACTIONS, DECLARATION: DECLARATION, MAX_ITEMS: 30, problem: problem };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else root.InspectionForm = api;
})(typeof window !== 'undefined' ? window : globalThis);
