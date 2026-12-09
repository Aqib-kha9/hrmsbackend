/**
 * salaryCalculatorEngine.js
 * 
 * New Labour / Wage Code Compliant CTC Structure & Payroll Engine.
 * 100% mathematically aligned with the client's master payroll calculators:
 * - Final_CTC_Structure_Calculator_Exgratia.xlsx
 * - Final_CTC_Structure_Calculator_Exgretia_Horizontal-1=.xlsx
 */

function round2(val) {
  if (val === null || val === undefined || isNaN(val)) return 0;
  return Math.round((Number(val) + Number.EPSILON) * 100) / 100;
}

const STATE_ALIASES = {
  MP: ['MP', 'MADHYA PRADESH', 'INDORE', 'BHOPAL', 'JBP', 'JABALPUR', 'GWALIOR', 'UJJAIN'],
  UP: ['UP', 'UTTAR PRADESH', 'LUCKNOW', 'NOIDA', 'KANPUR', 'GHAZIABAD', 'VARANASI', 'AGRA'],
  MH: ['MH', 'MAHARASHTRA', 'NAGPUR', 'MUMBAI', 'PUNE', 'THANE', 'NASHIK'],
  RJ: ['RJ', 'RAJASTHAN', 'RAJSTHAN', 'JAIPUR', 'UDAIPUR', 'JODHPUR', 'KOTA'],
  DL: ['DL', 'DELHI', 'NEW DELHI', 'NCR'],
  HR: ['HR', 'HARYANA', 'GURUGRAM', 'GURGAON', 'FARIDABAD', 'MANESAR'],
  KA: ['KA', 'KARNATAKA', 'BENGALURU', 'BANGALORE', 'MYSURU'],
  GJ: ['GJ', 'GUJARAT', 'AHMEDABAD', 'SURAT', 'VADODARA', 'RAJKOT'],
  TN: ['TN', 'TAMIL NADU', 'CHENNAI', 'COIMBATORE', 'MADURAI'],
  TS: ['TS', 'TG', 'TELANGANA', 'HYDERABAD'],
  WB: ['WB', 'WEST BENGAL', 'KOLKATA'],
};

const METRO_CITIES = new Set(['MUMBAI', 'DELHI', 'NEW DELHI', 'KOLKATA', 'CHENNAI', 'BENGALURU', 'BANGALORE', 'HYDERABAD', 'PUNE', 'AHMEDABAD', 'GURUGRAM', 'NOIDA']);

function resolveStateAliases(stateInput = '') {
  const clean = String(stateInput || '').trim().toUpperCase();
  if (!clean) return [];
  for (const [code, aliases] of Object.entries(STATE_ALIASES)) {
    if (aliases.includes(clean) || aliases.some((a) => clean.includes(a))) {
      return [code, ...aliases];
    }
  }
  return [clean];
}

function isMetroLocation(locationOrCity = '') {
  const clean = String(locationOrCity || '').trim().toUpperCase();
  if (!clean) return false;
  for (const city of METRO_CITIES) {
    if (clean.includes(city)) return true;
  }
  return false;
}

/**
 * Standard Professional Tax slabs lookup (Fallback if DB slabs not provided)
 */
const DEFAULT_PT_SLABS = [
  // Madhya Pradesh
  { state: 'Madhya Pradesh', stateShort: 'MP', is_applicable: true, gender: 'All', from: 0, to: 18750, monthly: 0 },
  { state: 'Madhya Pradesh', stateShort: 'MP', is_applicable: true, gender: 'All', from: 18751, to: 25000, monthly: 125 },
  { state: 'Madhya Pradesh', stateShort: 'MP', is_applicable: true, gender: 'All', from: 25001, to: 33333, monthly: 166.67 },
  { state: 'Madhya Pradesh', stateShort: 'MP', is_applicable: true, gender: 'All', from: 33334, to: Infinity, monthly: 208.33 },

  // Maharashtra
  { state: 'Maharashtra', stateShort: 'MH', is_applicable: true, gender: 'Male', from: 0, to: 7500, monthly: 0 },
  { state: 'Maharashtra', stateShort: 'MH', is_applicable: true, gender: 'Male', from: 7501, to: 10000, monthly: 175 },
  { state: 'Maharashtra', stateShort: 'MH', is_applicable: true, gender: 'Male', from: 10001, to: Infinity, monthly: 208.33 },
  { state: 'Maharashtra', stateShort: 'MH', is_applicable: true, gender: 'Female', from: 0, to: 25000, monthly: 0 },
  { state: 'Maharashtra', stateShort: 'MH', is_applicable: true, gender: 'Female', from: 25001, to: Infinity, monthly: 208.33 },

  // Karnataka
  { state: 'Karnataka', stateShort: 'KA', is_applicable: true, gender: 'All', from: 0, to: 24999, monthly: 0 },
  { state: 'Karnataka', stateShort: 'KA', is_applicable: true, gender: 'All', from: 25000, to: Infinity, monthly: 200 },

  // Gujarat
  { state: 'Gujarat', stateShort: 'GJ', is_applicable: true, gender: 'All', from: 0, to: 12000, monthly: 0 },
  { state: 'Gujarat', stateShort: 'GJ', is_applicable: true, gender: 'All', from: 12001, to: Infinity, monthly: 200 },

  // Telangana
  { state: 'Telangana', stateShort: 'TS', is_applicable: true, gender: 'All', from: 0, to: 15000, monthly: 0 },
  { state: 'Telangana', stateShort: 'TS', is_applicable: true, gender: 'All', from: 15001, to: 20000, monthly: 150 },
  { state: 'Telangana', stateShort: 'TS', is_applicable: true, gender: 'All', from: 20001, to: Infinity, monthly: 200 },

  // Tamil Nadu
  { state: 'Tamil Nadu', stateShort: 'TN', is_applicable: true, gender: 'All', from: 0, to: 21000, monthly: 0 },
  { state: 'Tamil Nadu', stateShort: 'TN', is_applicable: true, gender: 'All', from: 21001, to: 30000, monthly: 31 },
  { state: 'Tamil Nadu', stateShort: 'TN', is_applicable: true, gender: 'All', from: 30001, to: 45000, monthly: 85 },
  { state: 'Tamil Nadu', stateShort: 'TN', is_applicable: true, gender: 'All', from: 45001, to: 60000, monthly: 127 },
  { state: 'Tamil Nadu', stateShort: 'TN', is_applicable: true, gender: 'All', from: 60001, to: 75000, monthly: 171 },
  { state: 'Tamil Nadu', stateShort: 'TN', is_applicable: true, gender: 'All', from: 75001, to: Infinity, monthly: 208.33 },

  // West Bengal
  { state: 'West Bengal', stateShort: 'WB', is_applicable: true, gender: 'All', from: 0, to: 10000, monthly: 0 },
  { state: 'West Bengal', stateShort: 'WB', is_applicable: true, gender: 'All', from: 10001, to: 15000, monthly: 110 },
  { state: 'West Bengal', stateShort: 'WB', is_applicable: true, gender: 'All', from: 15001, to: 25000, monthly: 130 },
  { state: 'West Bengal', stateShort: 'WB', is_applicable: true, gender: 'All', from: 25001, to: 40000, monthly: 150 },
  { state: 'West Bengal', stateShort: 'WB', is_applicable: true, gender: 'All', from: 40001, to: Infinity, monthly: 200 },
];

/**
 * Calculate Monthly Professional Tax based on State, Gender, and Monthly Gross
 */
function calculateProfessionalTax(monthlyGross, state = 'MP', gender = 'All', customSlabs = null) {
  if (!state) return 0;
  const aliases = resolveStateAliases(state);
  const cleanGender = (gender || 'All').trim().toLowerCase();
  const slabs = Array.isArray(customSlabs) && customSlabs.length > 0 ? customSlabs : DEFAULT_PT_SLABS;

  const gross = Number(monthlyGross) || 0;

  // Support legacy flat SystemSetting slabs that have no `state` field
  const hasStateTaggedSlabs = slabs.some((s) => s.state || s.state_short || s.stateShort);
  let stateSlabs = slabs;
  if (hasStateTaggedSlabs) {
    stateSlabs = slabs.filter((s) => {
      const sName = (s.state || '').toUpperCase().trim();
      const sShort = (s.state_short || s.stateShort || '').toUpperCase().trim();
      return aliases.includes(sName) || (sShort && aliases.includes(sShort));
    });
  }

  if (!stateSlabs || stateSlabs.length === 0) {
    return 0; // State without PT (DL, HR, UP, RJ, etc.)
  }

  // Find matching bracket
  for (const slab of stateSlabs) {
    if (slab.is_applicable === false) continue;
    const slabGender = (slab.gender || 'All').toLowerCase();
    const genderMatches = slabGender === 'all' || slabGender === cleanGender;
    if (!genderMatches) continue;

    const from = Number(slab.salary_from ?? slab.from ?? 0);
    const rawTo = slab.salary_to !== undefined ? slab.salary_to : slab.to;
    const to = (rawTo === null || rawTo === undefined || rawTo === Infinity)
      ? Infinity
      : Number(rawTo);
    const checkGross = Math.round(gross);

    if (checkGross >= from && checkGross <= to) {
      return Number(slab.monthly_tax ?? slab.monthly ?? slab.amount ?? 0);
    }
  }

  return 0;
}

/**
 * Validate salary structure against Government Statutory Rules
 */
function validateSalaryCompliance({
  ctcMonthly = 0,
  grossMonthly = 0,
  basicMonthly = 0,
  hraMonthly = 0,
  specialMonthly = 0,
  minimumWageMonthly = 0,
  isMetro = false,
  hraApplicable = true,
  pfApplicable = false,
  esicApplicable = false,
  esicWageLimit = 21000,
  state = 'MP',
  ptApplicable = true,
  ptMonthly = 0,
  basicPct = 0.50,
  hraMetroPct = 0.50,
  hraNonMetroPct = 0.40,
}) {
  const issues = [];
  const warnings = [];

  // 1. Wage Code Basic Floor Rule (driven by active global basicPct, default 50%)
  const activeBasicPct = Number(basicPct) > 0 ? Number(basicPct) : 0.50;
  const referenceBase = ctcMonthly > 0 ? ctcMonthly : grossMonthly;
  const minBasicFloor = round2(referenceBase * activeBasicPct);
  if (referenceBase > 0 && basicMonthly + 1 < minBasicFloor) {
    issues.push(`Basic Salary (₹${round2(basicMonthly)}) is below ${Math.round(activeBasicPct * 100)}% of Total CTC (₹${minBasicFloor}) under Wage Code rules.`);
  }

  // 2. Minimum Wage Floor Rule
  if (minimumWageMonthly > 0 && basicMonthly + 1 < minimumWageMonthly) {
    issues.push(`Basic Salary (₹${round2(basicMonthly)}) is below ${state} statutory Minimum Wage floor (₹${round2(minimumWageMonthly)}).`);
  }

  // 3. Positive Balancing Special Allowance Rule
  if (specialMonthly < -0.5) {
    issues.push(`CTC / Gross is insufficient to cover Basic + HRA + statutory benefits (Special Allowance is negative: ₹${round2(specialMonthly)}).`);
  }

  // 4. HRA Metro vs Non-Metro Advisory (driven by active rule rates)
  const expectedHraPct = hraApplicable ? (isMetro ? Number(hraMetroPct ?? 0.50) : Number(hraNonMetroPct ?? 0.40)) : 0;
  const expectedHra = round2(basicMonthly * expectedHraPct);
  if (hraApplicable && Math.abs(hraMonthly - expectedHra) > 5) {
    warnings.push(`HRA (₹${round2(hraMonthly)}) differs from standard ${isMetro ? `Metro ${Math.round(expectedHraPct * 100)}%` : `Non-Metro ${Math.round(expectedHraPct * 100)}%`} of Basic (₹${expectedHra}).`);
  }

  // 5. ESIC Eligibility Ceiling (<= ₹21,000/month)
  if (esicApplicable && grossMonthly > esicWageLimit) {
    warnings.push(`ESIC is enabled while Monthly Gross (₹${round2(grossMonthly)}) exceeds statutory ceiling (₹${esicWageLimit}).`);
  }

  // 6. PT Applicability Check
  if (!ptApplicable && ptMonthly === 0) {
    // Allowed only if state exempt or explicit waiver
  }

  return {
    compliant: issues.length === 0,
    issues,
    warnings,
    hraRule: hraApplicable
      ? (isMetro ? `Metro (${Math.round(Number(hraMetroPct ?? 0.50) * 100)}% of Basic)` : `Non-Metro (${Math.round(Number(hraNonMetroPct ?? 0.40) * 100)}% of Basic)`)
      : 'Exempt / Disabled',
  };
}

/**
 * Pure Forward Salary Calculator given CTC
 */
function computeSalaryFromCTC(ctcAnnual, params = {}) {
  const ctc = Math.max(0, Number(ctcAnnual) || 0);

  // Configuration & Defaults
  const basicPct = params.basicPct !== undefined ? Number(params.basicPct) : 0.50;
  const isMetro = params.isMetro !== undefined ? Boolean(params.isMetro) : (Number(params.hraPct) >= 0.49);
  const hraApplicable = params.hraApplicable !== false;
  const hraPct = !hraApplicable ? 0 : (params.hraPct !== undefined ? Number(params.hraPct) : (isMetro ? 0.50 : 0.40));
  const monthlyMinWage = Math.max(0, Number(params.minimumWage) || 0);
  const annualMinWage = monthlyMinWage * 12;

  // PF Rules
  const pfApplicable = params.pfApplicable === true || params.pfApplicable === 'Yes';
  const pfWageLimit = params.pfWageLimit !== undefined ? Number(params.pfWageLimit) : 15000; // 0 = no limit
  const employerPfPct = params.employerPfPct !== undefined ? Number(params.employerPfPct) : 0.13; // 13% default
  const employeePfPct = params.employeePfPct !== undefined ? Number(params.employeePfPct) : 0.12; // 12% default

  // ESIC Rules
  const esicApplicable = params.esicApplicable === true || params.esicApplicable === 'Yes';
  const esicCalcBase = (params.esicCalcBase || 'Gross').toLowerCase() === 'gross' ? 'Gross' : 'Basic';
  const esicWageLimit = params.esicWageLimit !== undefined ? Number(params.esicWageLimit) : 21000;
  const employerEsicPct = params.employerEsicPct !== undefined ? Number(params.employerEsicPct) : 0.0325;
  const employeeEsicPct = params.employeeEsicPct !== undefined ? Number(params.employeeEsicPct) : 0.0075;

  // Gratuity Rules
  const gratuityApplicable = params.gratuityApplicable !== false && params.gratuityApplicable !== 'No';
  const gratuityPct = params.gratuityPct !== undefined ? Number(params.gratuityPct) : 0.0481;

  // Bonus Rules (Payment of Bonus Act)
  const bonusApplicable = params.bonusApplicable === true || params.bonusApplicable === 'Yes';
  const bonusPct = params.bonusPct !== undefined ? Number(params.bonusPct) : 0.0833;
  const bonusWageLimit = params.bonusWageLimit !== undefined ? Number(params.bonusWageLimit) : 21000;

  // Step 1: Basic Salary (New Wage Code 50% of CTC vs Minimum Wage floor)
  const basicByCTC = ctc * basicPct;
  const basicAnnual = Math.max(basicByCTC, annualMinWage);
  const basicMonthly = basicAnnual / 12;
  const basicCalculatedOn = annualMinWage > basicByCTC ? 'Minimum Wage' : '% of CTC';

  // Step 2: Employer PF
  let employerPf = 0;
  let employeePf = 0;
  if (pfApplicable) {
    const pfBase = pfWageLimit > 0 ? Math.min(basicAnnual, pfWageLimit * 12) : basicAnnual;
    employerPf = round2(pfBase * employerPfPct);
    employeePf = round2(pfBase * employeePfPct);
  }

  // Step 3: Gratuity
  const gratuity = gratuityApplicable ? round2(basicAnnual * gratuityPct) : 0;

  // Step 4: Bonus (Statutory <= 21k/mo vs Exgratia > 21k/mo)
  let statutoryBonus = 0;
  let exgratiaBonus = 0;
  if (bonusApplicable) {
    if (basicMonthly <= bonusWageLimit) {
      statutoryBonus = round2(Math.max(7000, monthlyMinWage) * 12 * bonusPct);
    } else {
      exgratiaBonus = round2(basicAnnual * bonusPct);
    }
  }

  // Step 5: Employer & Employee ESIC + Gross Salary
  let employerEsic = 0;
  let employeeEsic = 0;
  let grossAnnual = 0;

  const otherEmployerCosts = employerPf + gratuity + statutoryBonus + exgratiaBonus;

  if (!esicApplicable) {
    grossAnnual = round2(ctc - otherEmployerCosts);
  } else {
    if (esicCalcBase === 'Basic') {
      const esicBase = esicWageLimit > 0 ? Math.min(basicAnnual, esicWageLimit * 12) : basicAnnual;
      employerEsic = round2(esicBase * employerEsicPct);
      employeeEsic = round2(esicBase * employeeEsicPct);
      grossAnnual = round2(ctc - otherEmployerCosts - employerEsic);
    } else {
      // Base = Gross: Gross * (1 + employerEsicPct) = ctc - otherEmployerCosts
      const rawGross = (ctc - otherEmployerCosts) / (1 + employerEsicPct);
      const esicBase = esicWageLimit > 0 ? Math.min(rawGross, esicWageLimit * 12) : rawGross;
      employerEsic = round2(esicBase * employerEsicPct);
      employeeEsic = round2(esicBase * employeeEsicPct);
      grossAnnual = round2(ctc - otherEmployerCosts - employerEsic);
    }
  }

  const grossMonthly = grossAnnual / 12;

  // Step 6: HRA, Other Fixed & Special Allowance (Balancing)
  const inputOtherFixed = params.otherFixedAllowances ? Number(params.otherFixedAllowances) : 0;
  const otherFixedAnnual = params.isOtherFixedMonthly ? inputOtherFixed * 12 : inputOtherFixed;

  const hraAnnual = hraApplicable ? round2(Math.max(0, Math.min(basicAnnual * hraPct, Math.max(0, grossAnnual - basicAnnual)))) : 0;
  const otherFixedAllocated = round2(Math.max(0, Math.min(otherFixedAnnual, Math.max(0, grossAnnual - basicAnnual - hraAnnual))));
  const specialAllowanceAnnual = round2(grossAnnual - basicAnnual - hraAnnual - otherFixedAllocated);
  const isSpecialAllowanceNegative = specialAllowanceAnnual < 0;

  // Step 7: Professional Tax & Monthly Deductions
  const ptApplicable = params.ptApplicable !== false && params.ptApplicable !== 'No';
  const ptMonthly = !ptApplicable
    ? 0
    : (params.ptAmountOverride !== undefined && params.ptAmountOverride !== null
        ? Number(params.ptAmountOverride)
        : calculateProfessionalTax(grossMonthly, params.state, params.gender, params.customPtSlabs));
  const ptAnnual = round2(ptMonthly * 12);

  const tdsMonthly = Number(params.tdsMonthly) || 0;
  const lwfMonthly = Number(params.lwfMonthly) || 0;
  const loanEmiMonthly = Number(params.loanEmiMonthly) || 0;
  const otherDeductionsMonthly = Number(params.otherDeductionsMonthly) || 0;

  const employeeDeductionsAnnual = round2(
    employeePf +
    employeeEsic +
    ptAnnual +
    (tdsMonthly * 12) +
    (lwfMonthly * 12) +
    (loanEmiMonthly * 12) +
    (otherDeductionsMonthly * 12)
  );

  const netTakeHomeAnnual = round2(grossAnnual - employeeDeductionsAnnual);
  const netTakeHomeMonthly = round2(netTakeHomeAnnual / 12);

  const currentTakeHome = Number(params.currentTakeHome) || 0;
  const differenceInTakeHome = currentTakeHome > 0 ? round2(netTakeHomeMonthly - currentTakeHome) : 0;

  const compliance = validateSalaryCompliance({
    ctcMonthly: round2(ctc / 12),
    grossMonthly: round2(grossMonthly),
    basicMonthly: round2(basicMonthly),
    hraMonthly: round2(hraAnnual / 12),
    specialMonthly: round2(specialAllowanceAnnual / 12),
    minimumWageMonthly: monthlyMinWage,
    isMetro,
    hraApplicable,
    pfApplicable,
    esicApplicable,
    esicWageLimit,
    state: params.state || 'MP',
    ptApplicable,
    ptMonthly: round2(ptMonthly),
    basicPct,
    hraMetroPct: params.hraMetroPct !== undefined ? Number(params.hraMetroPct) : (isMetro ? hraPct : 0.50),
    hraNonMetroPct: params.hraNonMetroPct !== undefined ? Number(params.hraNonMetroPct) : (!isMetro && hraApplicable ? hraPct : 0.40),
  });

  return {
    // Annual Figures
    annual: {
      ctc: round2(ctc),
      basic: round2(basicAnnual),
      hra: round2(hraAnnual),
      otherFixed: round2(otherFixedAllocated),
      specialAllowance: round2(specialAllowanceAnnual),
      gross: round2(grossAnnual),
      employerPf: round2(employerPf),
      employerEsic: round2(employerEsic),
      gratuity: round2(gratuity),
      statutoryBonus: round2(statutoryBonus),
      exgratiaBonus: round2(exgratiaBonus),
      totalEmployerBenefits: round2(otherEmployerCosts + employerEsic),
      employeePf: round2(employeePf),
      employeeEsic: round2(employeeEsic),
      pt: round2(ptAnnual),
      tds: round2(tdsMonthly * 12),
      lwf: round2(lwfMonthly * 12),
      loanEmi: round2(loanEmiMonthly * 12),
      otherDeductions: round2(otherDeductionsMonthly * 12),
      totalDeductions: round2(employeeDeductionsAnnual),
      netTakeHome: round2(netTakeHomeAnnual),
    },

    // Monthly Figures
    monthly: {
      ctc: round2(ctc / 12),
      basic: round2(basicMonthly),
      hra: round2(hraAnnual / 12),
      otherFixed: round2(otherFixedAllocated / 12),
      specialAllowance: round2(specialAllowanceAnnual / 12),
      gross: round2(grossMonthly),
      employerPf: round2(employerPf / 12),
      employerEsic: round2(employerEsic / 12),
      gratuity: round2(gratuity / 12),
      statutoryBonus: round2(statutoryBonus / 12),
      exgratiaBonus: round2(exgratiaBonus / 12),
      employeePf: round2(employeePf / 12),
      employeeEsic: round2(employeeEsic / 12),
      pt: round2(ptMonthly),
      tds: round2(tdsMonthly),
      lwf: round2(lwfMonthly),
      loanEmi: round2(loanEmiMonthly),
      otherDeductions: round2(otherDeductionsMonthly),
      totalDeductions: round2(employeeDeductionsAnnual / 12),
      netTakeHome: round2(netTakeHomeMonthly),
    },

    // Meta & Compliance Info
    meta: {
      calculationBasis: params.basis || 'CTC',
      inputAmount: Number(params.amount) || 0,
      state: params.state || 'MP',
      wagesCategory: params.wagesCategory || 'Skilled',
      monthlyMinimumWage: round2(monthlyMinWage),
      basicCalculatedOn,
      isSpecialAllowanceNegative,
      isMetro,
      hraPct,
      hraApplicable,
      pfApplicable,
      pfWageLimit,
      esicApplicable,
      esicCalcBase,
      bonusApplicable,
      gratuityApplicable,
      ptApplicable,
      currentTakeHome: round2(currentTakeHome),
      differenceInTakeHome: round2(differenceInTakeHome),
      compliance,
    },
  };
}

/**
 * High-Precision Binary Search Solver
 * Derives exact CTC when input basis is "Gross" or "Net Take Home"
 */
function solveCTCFromTarget(targetAnnualAmount, basis = 'Gross', params = {}) {
  const target = Math.max(0, Number(targetAnnualAmount) || 0);
  if (target === 0) return 0;

  let low = target * 0.5;
  let high = target * 3.0;

  for (let i = 0; i < 40; i++) {
    const mid = (low + high) / 2;
    const res = computeSalaryFromCTC(mid, params);
    const achieved = basis === 'Net Take Home' ? res.annual.netTakeHome : res.annual.gross;

    if (achieved < target) {
      low = mid;
    } else {
      high = mid;
    }

    if (Math.abs(achieved - target) < 0.005) {
      break;
    }
  }

  return (low + high) / 2;
}

/**
 * Universal Master Salary Calculator
 * Accepts any basis: 'CTC', 'Gross', or 'Net Take Home'
 */
function calculateSalaryStructure(inputParams = {}) {
  const basis = inputParams.basis || 'CTC';
  const rawAmount = Number(inputParams.amount) || 0;
  const isMonthly = inputParams.isMonthly !== undefined
    ? inputParams.isMonthly
    : rawAmount <= 100000; // Auto-detect: <= 100k implies monthly

  const annualTarget = isMonthly ? rawAmount * 12 : rawAmount;

  let finalAnnualCTC = annualTarget;

  if (basis === 'Gross' || basis === 'Net Take Home') {
    finalAnnualCTC = solveCTCFromTarget(annualTarget, basis, inputParams);
  }

  return computeSalaryFromCTC(finalAnnualCTC, {
    ...inputParams,
    basis,
    amount: rawAmount,
  });
}

module.exports = {
  round2,
  calculateProfessionalTax,
  calculateSalaryStructure,
  computeSalaryFromCTC,
  solveCTCFromTarget,
  validateSalaryCompliance,
  resolveStateAliases,
  isMetroLocation,
  DEFAULT_PT_SLABS,
};
