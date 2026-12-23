// Solar credit (SREC) programs, Massachusetts SMART rates, state tax rates and utility averages used by the financial model.
// Kept by hand: there is no free feed for these. Update the numbers and the dates next to them; every one can also be typed over in the app.
// checked = when these were last compared with the sources.
const FIN_INC={
  checked:'2026-12-23',

  // $/MWh. price = last reported market price. ceiling = what a power supplier pays instead of buying a credit, by year
  // (the last year listed holds from then on; grow = yearly change after the last year). baseYear = ceiling year the price belongs to.
  srec:{
    dc:{name:'Washington, DC SREC',price:394,asOf:'Dec 2026',baseYear:2026,maxMw:15,
      ceiling:{2024:480,2025:460,2026:440,2027:420,2028:400,2029:380,2030:360,2031:340,2032:320,2033:300,2042:100},
      law:'https://code.dccouncil.gov/us/dc/council/code/sections/34-1434',market:'https://www.flettexchange.com/markets/washington-dc/market-prices'},
    md:{name:'Maryland SREC',price:40,asOf:'Dec 2026',baseYear:2026,
      ceiling:{2025:55,2026:45,2027:35,2028:32.5,2029:25,2030:22.5},
      law:'https://mgaleg.maryland.gov/mgawebsite/Laws/StatuteText?article=gpu&section=7-705&enactments=false',market:'https://www.flettexchange.com/markets/maryland/market-prices'},
    // Worth 1.5 regular credits for 15 years, then a regular Maryland SREC
    mdc:{name:'Maryland Certified SREC',price:58.5,asOf:'Dec 2026',baseYear:2026,maxMw:5,term:15,then:'md',from:'2024-07-01',before:'2028-01-01',
      ceiling:{2025:82.5,2026:67.5,2027:52.5,2028:48.75,2029:37.5,2030:33.75},
      law:'https://mgaleg.maryland.gov/mgawebsite/Laws/StatuteText?article=gpu&section=7-709.1&enactments=false',market:'https://www.flettexchange.com/markets/maryland-certified/market-prices'},
    vad:{name:'Virginia Distributed REC',price:34.5,asOf:'Dec 2026',baseYear:2026,maxMw:1,
      ceiling:{2026:78.82},grow:0.01,
      law:'https://law.lis.virginia.gov/vacode/title56/chapter23/section56-585.5/',market:'https://www.flettexchange.com/markets/virginia/market-prices'},
    vag:{name:'Virginia general REC',price:17,asOf:'Dec 2026',baseYear:2026,
      ceiling:{2026:47.29},grow:0.01,
      law:'https://law.lis.virginia.gov/vacode/title56/chapter23/section56-585.5/',market:'https://www.flettexchange.com/markets/virginia/market-prices'},
    pa:{name:'Pennsylvania SREC',price:22,asOf:'Dec 2026',baseYear:2026,
      ceiling:{2026:200},
      law:'https://www.flettexchange.com/markets/pennsylvania/market-specifications',market:'https://www.flettexchange.com/markets/pennsylvania/market-prices'},
  },

  // Massachusetts SMART 3.0, $/kWh, fixed for 20 years. Projects over 25 kW AC: base + extras − value of energy. Smaller: flat.
  smart:{name:'Massachusetts SMART',term:20,maxKw:5000,
    law:'https://www.mass.gov/doc/smart-30-py27-annual-report/download',market:'https://www.mass.gov/info-details/smart-30-program-details',
    years:{
      2026:{flat:0.03,base:[[250,0.2807],[500,0.2430],[1000,0.2317],[5000,0.1790]],
        site:{none:0,roof:0.03,bigroof:0.04,canopy:0.08,ag:0.09,float:0.04,landfill:0.06,brown:0.04,rack:0.04},buyer:{none:0,lowinc:0.05,public:0.04},
        value:{'R-1':0.32303,'R-2':0.32303,'G-1':0.27746,'G-2 NEMA':0.20108,'G-2 WCMA':0.19827,'G-2 SEMA':0.20321,'G-3 NEMA':0.19837,'G-3 WCMA':0.19556,'G-3 SEMA':0.20050}},
      2027:{flat:0.03,base:[[250,0.2548],[500,0.2214],[1000,0.2780],[5000,0.2148]],
        site:{none:0,roof:0.03,bigroof:0.04,canopy:0.09,ag:0.10,float:0.05,landfill:0.05,brown:0.05,rack:0.05},buyer:{none:0,lowinc:0.06,public:0.04},
        value:{'R-1':0.32387,'R-2':0.32387,'G-1':0.26652,'G-2 NEMA':0.19476,'G-2 WCMA':0.19408,'G-2 SEMA':0.19920,'G-3 NEMA':0.18954,'G-3 WCMA':0.18886,'G-3 SEMA':0.19398}},
    }},

  // Top corporate income tax rate for 2026, %. New Jersey: 11.5% above $10 million of income.
  stateTax:{VA:6,MD:8.25,DC:8.25,MA:8,PA:7.49,NJ:9},
  stateTaxSrc:'https://taxfoundation.org/data/all/state/state-corporate-income-tax-rates-brackets/',

  // Average price customers paid with supply included, 2024, ¢/kWh (EIA Form 861)
  utilAvg:{year:2024,biz:{dom:8.86,pepdc:19.98,pepmd:14.77,bge:16.17,smeco:12.60,ngma:23.03},res:{dom:14.09,pepdc:16.58,pepmd:20.08,bge:17.91,smeco:14.84,ngma:33.60}},

  // Installed cost of non-residential solar-only projects, $/W DC, installed 2021–2023 (Berkeley Lab, Tracking the Sun 2024):
  // [kW up to, 20th percentile, middle, 80th percentile, projects]. Its other states here have no recent business prices.
  cost:{src:'https://emp.lbl.gov/tracking-the-sun',
    MD:[[100,2.39,2.86,3.26,121],[1000,1.75,1.98,2.48,55]],
    MA:[[100,2.49,3.00,3.58,341],[1000,2.07,2.62,3.18,316],[Infinity,1.33,1.64,2.38,48]]},
};
