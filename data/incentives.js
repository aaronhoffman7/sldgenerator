// Laws, program rules and utility tariffs that have no free public feed, so they are kept by hand.
// Everything that does have a feed (market prices, tax rates, inflation, benchmarks) is in prices.js and refreshed by a script.
// Every number here is listed on the Financial Model tab, where a project can also type over it.
// checked = when these were last compared with the sources. The app warns when that is over six months ago.
const FIN_INC={
  checked:'2026-12-23',

  // Solar credit programs. Market prices come from prices.js: gats = the state average there, times = this program's share of it.
  // ceiling = $/MWh a power supplier pays instead of buying a credit, by year (the last year listed holds from then on;
  // grow = yearly change after the last year). No ceiling = the price is held flat.
  srec:{
    dc:{name:'Washington, DC SREC',gats:'DC',maxMw:15,
      ceiling:{2024:480,2025:460,2026:440,2027:420,2028:400,2029:380,2030:360,2031:340,2032:320,2033:300,2042:100},
      law:'https://code.dccouncil.gov/us/dc/council/code/sections/34-1434'},
    // The reported Maryland average is mostly certified credits, which count 1.5 times
    md:{name:'Maryland SREC',gats:'MD',times:0.6667,
      ceiling:{2025:55,2026:45,2027:35,2028:32.5,2029:25,2030:22.5},
      law:'https://mgaleg.maryland.gov/mgawebsite/Laws/StatuteText?article=gpu&section=7-705&enactments=false'},
    // Worth 1.5 regular credits for 15 years, then a regular Maryland SREC
    mdc:{name:'Maryland Certified SREC',gats:'MD',maxMw:5,term:15,then:'md',from:'2024-07-01',before:'2028-01-01',
      ceiling:{2025:82.5,2026:67.5,2027:52.5,2028:48.75,2029:37.5,2030:33.75},
      law:'https://mgaleg.maryland.gov/mgawebsite/Laws/StatuteText?article=gpu&section=7-709.1&enactments=false'},
    vad:{name:'Virginia Distributed REC',gats:'VA',maxMw:1,ceiling:{2026:78.82},grow:0.01,
      law:'https://law.lis.virginia.gov/vacode/title56/chapter23/section56-585.5/'},
    // No separate price is reported: scaled down by the two programs' ceilings, 47.29 ÷ 78.82
    vag:{name:'Virginia general REC',gats:'VA',times:0.6,ceiling:{2026:47.29},grow:0.01,
      law:'https://law.lis.virginia.gov/vacode/title56/chapter23/section56-585.5/'},
    pa:{name:'Pennsylvania SREC',gats:'PA',law:'https://pennaeps.com/'}, // ceiling is twice the market price, so it never binds
    de:{name:'Delaware SREC',gats:'DE',law:'https://delcode.delaware.gov/title26/c001/sc03a/index.html'},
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

  // Federal tax credit (section 48E), corporate tax and depreciation. Percent unless noted; dates are the legal deadlines.
  itc:{src:'https://www.law.cornell.edu/uscode/text/26/48E',
    full:30,base:6,smallKw:1000,addFull:10,addBase:2,   // under smallKw AC the full rate applies without the wage rules
    solarStartBy:'2026-07-04',solarServiceBy:'2027-12-31',foreignFrom:'2026-01-01',buildYears:4,
    storage:{2033:100,2034:75,2035:50,2036:0},          // share of the credit for storage, by construction start year
    directPay:{2023:100,2024:90,2025:85,2026:0},        // cash payment to owners that pay no income tax, 1 MW and up without US-made content
    fedTax:21,cut:50,                                   // cut = share of the credit taken off the depreciable cost
    macrs:[20,32,19.2,11.52,11.52,5.76],bonus:100},

  // Dominion Energy Virginia Schedule GS-2, effective 01-01-26, with the riders in Dominion's filed exhibit of 11-01-26.
  gs2:{start:'2026-01-01',riderDate:'2026-11-01',src:'https://www.dominionenergy.com/virginia/rates-and-tariffs/business-rates',
    customer:31.90,                                                                    // $ per 30 days
    nonDemand:{dist:0.035418,genSummer:0.030838,genOther:0.025627,trans:0.01476},      // $/kWh
    demand:{distKw:4.963,dist:0.000079,genKwSummer:1.803,genKwOther:0.588,gen:[0.039031,0.021879,0.009461,0.002301],transKw:1.971}, // gen: first, second, third 150 kWh/kW, rest
    useTax:[0.001565,0.001055,0.000845],minPerKw:4.39,                                 // use tax: first 2,500 kWh, to 50,000, rest
    // [name, effective, ¢/kWh on non-demand bills, ¢/kWh on demand bills, $/kW on demand bills, switches at 50% load factor]
    // "Switches": on demand bills the ¢/kWh applies up to 50% load factor and the $/kW above it.
    riders:[
      ['Fuel (A)','07-01-26',3.7648,3.7648,0,false],
      ['Deferred fuel cost','08-01-26',0.2901,0.2901,0,false],
      ['Transmission (T1)','09-01-26',2.9476,0,3.798,false],
      ['Offshore wind (OSW)','09-01-26',0.9231,0.9231,3.366,true],
      ['Renewable standard (RPS)','09-01-26',0.5520,0.5520,0,false],
      ['Clean energy (CE)','05-01-26',0.4480,0.4480,1.633,true],
      ['Generation (GEN)','04-01-26',0.4375,0.4375,1.581,true],
      ['Distribution (DIST)','06-01-26',0.4174,0,1.482,false],
      ['Nuclear life extension (SNA)','09-01-26',0.3674,0.3674,1.322,true],
      ['Coal ash closure (CCR)','01-01-26',0.1765,0.1765,0,false],
      ['Energy efficiency (C4A)','09-01-26',0.0967,0.0967,0,false],
      ['Environmental (E)','11-01-26',0.0618,0.0618,0.222,true],
      ['Chesterfield plant (CERC)','03-01-26',0.0574,0.0574,0.208,true],
      ['Peak shaving (C1A)','09-01-26',0.0335,0.0335,0,false],
      ['Universal service (PIPP)','11-01-26',0.0158,0.0158,0,false],
      ['Small modular reactor (SMR)','09-01-26',0.0130,0.0130,0.046,true],
      ['Sales and use tax surcharge','01-01-26',0.0712,0.0712,0,false],
    ]},
};
