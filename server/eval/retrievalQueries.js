// Hand-labelled retrieval benchmark for Scheme Companion.
//
// Each query describes a realistic request. `profile` mirrors the structured
// output of the Groq profile extractor (including the official-vocabulary
// `searchQuery`), but is pinned here so the benchmark measures retrieval, not
// LLM variance or call cost.
//
// `relevant` lists schemes a human judged to be genuine answers to the
// request. Labels were chosen by reading scheme names and descriptions in the
// live catalogue; each query is capped at five relevant schemes so Recall@5
// has a stable denominator. The list is a subset of all possibly relevant
// schemes, so every configuration is scored against the same pessimistic
// gold set.
//
// externalId is unique across active schemes and stable across syncs; name is
// carried for readability and is cross-checked by the runner when present.

export const RETRIEVAL_QUERIES = [
  {
    id: "q01",
    query:
      "I am a 20-year-old girl from Delhi studying engineering and need help paying my tuition fees.",
    profile: {
      searchQuery:
        "engineering scholarship for girl students, technical education tuition fee assistance, higher education financial aid",
      state: "delhi",
      primaryIntent: "scholarship",
      educationLevel: "higher_education",
      gender: "female",
      supportTypes: ["scholarship", "fee_assistance"],
    },
    relevant: [
      { externalId: "psgs-deg", name: "Pragati Scholarship Scheme For Girl Students (Technical Degree)" },
      { externalId: "dhtess", name: "Delhi Higher & Technical Education Support Scheme" },
      { externalId: "mcmlfas", name: "Merit Cum Means Linked Financial Assistance Scheme" },
      { externalId: "csss-cus", name: "Pradhan Mantri Uchchatar Shiksha Protsahan (PM-USP) Central Sector Scheme of Scholarship for College and University students" },
    ],
  },
  {
    id: "q02",
    query:
      "I am a widow in Delhi and need a monthly pension to raise my children.",
    profile: {
      searchQuery:
        "widow pension, financial assistance for widows, family death benefit, monthly pension for destitute women",
      state: "delhi",
      primaryIntent: "widow-support",
      gender: "female",
    },
    relevant: [
      { externalId: "dpswdwp", name: "Delhi Pension Scheme To Women In Distress (Widow Pension)" },
      { externalId: "ignwps", name: "Indira Gandhi National Widow Pension Scheme" },
      { externalId: "nfbs", name: "National Family Benefit Scheme" },
    ],
  },
  {
    id: "q03",
    query:
      "My father is 66 and lives in Maharashtra. He has no income and needs an old-age pension.",
    profile: {
      searchQuery:
        "old age pension, senior citizen monthly pension, financial assistance for elderly without income",
      state: "maharashtra",
      primaryIntent: "pension",
      age: 66,
    },
    relevant: [
      { externalId: "nsap-ignoaps", name: "NSAP - Indira Gandhi National Old Age Pension Scheme" },
      { externalId: "igoapsm", name: "Indira Gandhi National Old Age Pension Scheme (Maharashtra)" },
      { externalId: "sgngs", name: "Sanjay Gandhi Niradhar Grant Scheme" },
    ],
  },
  {
    id: "q04",
    query:
      "I am a small farmer in Maharashtra and my crops were damaged by heavy rain. I need crop insurance.",
    profile: {
      searchQuery:
        "crop insurance, crop loss compensation, agricultural insurance scheme for farmers",
      state: "maharashtra",
      primaryIntent: "farmer",
      occupation: "farmer",
    },
    relevant: [
      { externalId: "pmfby", name: "Pradhan Mantri Fasal Bima Yojna (PMFBY)" },
      { externalId: "nai", name: "National Agriculture Insurance Scheme" },
    ],
  },
  {
    id: "q05",
    query:
      "We need financial help for my father's cancer chemotherapy. Our family income is very low.",
    profile: {
      searchQuery:
        "financial assistance for cancer treatment, cancer patient fund, chemotherapy medical aid, critical illness financial help",
      state: "unknown",
      primaryIntent: "medical",
    },
    relevant: [
      { externalId: "hmcpf", name: "Rastriya Arogya Nidhi - Health Minister's Cancer Patient Fund" },
      { externalId: "fasiiiaivcp", name: "Financial Assistance for Stage III & IV Cancer Patients" },
      { externalId: "css", name: "Cancer Suraksha Scheme" },
      { externalId: "gpstbcomd", name: "Grants To Patients Suffering From Tuberculosis/Cancer And Other Major Diseases" },
      { externalId: "cmfccs", name: "Chief Minister's Free Cancer Chemotherapy Scheme" },
    ],
  },
  {
    id: "q06",
    query:
      "I lost my job and want short-term skill training with a stipend in Bihar.",
    profile: {
      searchQuery:
        "skill training with stipend, vocational training, apprenticeship, unemployment allowance",
      state: "bihar",
      primaryIntent: "unemployed",
      occupation: "unemployed",
    },
    relevant: [
      { externalId: "pmkvy-stt", name: "Pradhan Mantri Kaushal Vikas Yojana - Short Term Training" },
      { externalId: "naps", name: "National Apprenticeship Promotion Scheme-2" },
      { externalId: "pmis", name: "Prime Minister's Internship Scheme" },
      { externalId: "mnssby", name: "Mukhyamantri Nischay Swayam Sahayata Bhatta Yojna" },
    ],
  },
  {
    id: "q07",
    query:
      "I need seed funding and incubation support for my women-led startup.",
    profile: {
      searchQuery:
        "startup seed funding, women entrepreneur funding, incubation support, startup capital assistance",
      state: "unknown",
      primaryIntent: "startup-funding",
      occupation: "startup",
    },
    relevant: [
      { externalId: "sisfs-fs", name: "Startup India Seed Fund Scheme- For Startups" },
      { externalId: "ffs", name: "Fund of Funds for Startups" },
      { externalId: "genesis", name: "GEN-NEXT Support for Innovative Startups (GENESIS)" },
      { externalId: "cgss", name: "Credit Guarantee Scheme for Startups" },
      { externalId: "sawemu", name: "Scheme Of Assistance To Women Entrepreneurs (Mahalir Udavi)" },
    ],
  },
  {
    id: "q08",
    query:
      "I need an education loan for my daughter's college admission in Tamil Nadu.",
    profile: {
      searchQuery:
        "education loan, student loan, college tuition loan, interest subsidy",
      state: "tamilnadu",
      primaryIntent: "loan",
      educationLevel: "higher_education",
      supportTypes: ["education_loan"],
    },
    relevant: [
      { externalId: "pmvs", name: "Pradhan Mantri Vidyalaxmi (PM-Vidyalaxmi) Scheme" },
      { externalId: "els-nmdfc", name: "Education Loan Scheme of NMDFC" },
      { externalId: "els-nsfdc", name: "Education Loan Scheme (NSFDC)" },
    ],
  },
  {
    id: "q09",
    query:
      "I live in Gujarat and need a loan plus interest subsidy to study abroad.",
    profile: {
      searchQuery:
        "overseas education loan, foreign study loan, interest subsidy for study abroad",
      state: "gujarat",
      primaryIntent: "loan",
      educationLevel: "higher_education",
      supportTypes: ["education_loan"],
    },
    relevant: [
      { externalId: "6islbsa", name: "6% Interest Subsidy on Loans taken through Banks for Study Abroad" },
      { externalId: "fsls", name: "Foreign Study Loan Scheme (GUEEDC)" },
      { externalId: "lfs-sebc", name: "Loan For Foreign Study (S.E.B.C.)" },
      { externalId: "dacssiselosobcebc", name: "Dr Ambedkar Central Sector Scheme of Interest Subsidy on Educational Loans for Overseas Studies for Other Backward Classes (OBCs) and Economically Backward Classes (EBCs)" },
    ],
  },
  {
    id: "q10",
    query:
      "I need free health insurance for my poor family in Tamil Nadu because we cannot afford hospital bills.",
    profile: {
      searchQuery:
        "health insurance for poor family, free hospital treatment, medical insurance",
      state: "tamilnadu",
      primaryIntent: "medical",
    },
    relevant: [
      { externalId: "cmchis", name: "Chief Minister's Comprehensive Health Insurance Scheme" },
      { externalId: "cmchis-tn", name: "Chief Minister's Comprehensive Health Insurance Scheme - Tamil Nadu" },
    ],
  },
  {
    id: "q11",
    query:
      "I am a pregnant construction worker and need maternity financial assistance.",
    profile: {
      searchQuery:
        "maternity benefit, maternity financial assistance, delivery assistance for construction worker",
      state: "unknown",
      primaryIntent: "maternity",
      gender: "female",
      occupation: "worker",
    },
    relevant: [
      { externalId: "mafcw", name: "Maternity Assistance for the Construction Workers" },
      { externalId: "mafcws", name: "Maternity Assistance for the Construction Worker" },
      { externalId: "mbsukbocwwb", name: "Maternity Financial Assistance (UKBOCWWB)" },
      { externalId: "mbhpbocwwb", name: "Maternity Benefit (HPBOCWWB)" },
      { externalId: "mbdakbocwwb", name: "Maternity Benefit/Delivery Assistance (K.B.O.C.W.W.B)" },
    ],
  },
  {
    id: "q12",
    query:
      "I need financial help to build a pucca house in Odisha.",
    profile: {
      searchQuery:
        "housing subsidy, pucca house construction assistance, rural housing scheme",
      state: "odisha",
      primaryIntent: "housing",
    },
    relevant: [
      { externalId: "bpgy", name: "Biju Pucca Ghar Yojana" },
      { externalId: "pgy", name: "Pucca Ghar Yojana (Mining)" },
      { externalId: "pmay-u", name: "Pradhan Mantri Awas Yojana - Urban" },
    ],
  },
  {
    id: "q13",
    query:
      "I want the subsidy to construct a toilet under Swachh Bharat.",
    profile: {
      searchQuery:
        "toilet construction subsidy, Swachh Bharat sanitation assistance",
      state: "unknown",
      primaryIntent: "sanitation",
    },
    relevant: [
      { externalId: "sbm-g-i", name: "Swachh Bharat Mission – Grameen PHASE I" },
      { externalId: "sbm-u", name: "Swachh Bharat Mission – Urban 2.0" },
    ],
  },
  {
    id: "q14",
    query:
      "My widowed mother is 62 and lives in Punjab. We need an old-age pension for her.",
    profile: {
      searchQuery:
        "widow pension, old age pension for widow, destitute women pension",
      state: "punjab",
      primaryIntent: "pension",
      gender: "female",
      age: 62,
    },
    relevant: [
      { externalId: "wdwps", name: "Widow / Destitute Women Pension Scheme - Punjab" },
      { externalId: "ignoapsp", name: "Indira Gandhi National Old Age Pension Scheme (Punjab)" },
      { externalId: "ignwpsp", name: "Indira Gandhi National Widow Pension Scheme (Punjab)" },
    ],
  },
  {
    id: "q15",
    query:
      "I belong to the Scheduled Caste community and need a post-matric scholarship for college.",
    profile: {
      searchQuery:
        "post matric scholarship for scheduled caste students, SC higher education scholarship",
      state: "unknown",
      primaryIntent: "scholarship",
      educationLevel: "higher_education",
      supportTypes: ["scholarship"],
    },
    relevant: [
      { externalId: "pmsfss", name: "Post-Matric Scholarship for SC students" },
      { externalId: "icar-pms-scstc", name: "ICAR - Post Matric Scholarship For Scheduled Caste / Scheduled Tribes Candidates" },
      { externalId: "pmsfssd", name: "Post Matric Scholarship for SC students (Delhi)" },
      { externalId: "pmssc", name: "Post Matric Scholarship For Scheduled Caste" },
    ],
  },
  {
    id: "q16",
    query:
      "I am from a minority community in Haryana and need a scholarship for higher education.",
    profile: {
      searchQuery:
        "minority higher education scholarship, minority fellowship, merit cum means scholarship",
      state: "haryana",
      primaryIntent: "scholarship",
      educationLevel: "higher_education",
      supportTypes: ["scholarship"],
    },
    relevant: [
      { externalId: "manf", name: "Maulana Azad National Fellowship For Minority Students" },
      { externalId: "hpms", name: "Haryana Post Matric Scholarship For Minority" },
      { externalId: "hmcms", name: "Haryana Merit Cum Means Scheme For Minority" },
    ],
  },
  {
    id: "q17",
    query:
      "I need a low-interest loan to start a small shop.",
    profile: {
      searchQuery:
        "small business loan, low interest loan, self employment loan",
      state: "unknown",
      primaryIntent: "business",
      occupation: "startup",
    },
    relevant: [
      { externalId: "pmmy", name: "Pradhan Mantri Mudra Yojana" },
      { externalId: "sui", name: "Stand-Up India" },
      { externalId: "pmegp", name: "Prime Minister's Employment Generation Programme" },
    ],
  },
  {
    id: "q18",
    query:
      "I am a woman and need a self-employment loan to start a tailoring business.",
    profile: {
      searchQuery:
        "women self employment loan, tailoring business loan, women entrepreneur loan",
      state: "unknown",
      primaryIntent: "business",
      gender: "female",
    },
    relevant: [
      { externalId: "msym", name: "Mahila Samridhi Yojana (Maharashtra)" },
      { externalId: "mmuyb", name: "Mukhyamantri Mahila Udyami Yojana" },
      { externalId: "sawemu", name: "Scheme Of Assistance To Women Entrepreneurs (Mahalir Udavi)" },
      { externalId: "pmmy", name: "Pradhan Mantri Mudra Yojana" },
    ],
  },
  {
    id: "q19",
    query:
      "I need financial assistance for the marriage of a poor girl in Delhi.",
    profile: {
      searchQuery:
        "marriage assistance for poor girl, kanya vivah financial assistance",
      state: "delhi",
      primaryIntent: "marriage",
    },
    relevant: [
      { externalId: "famdpwog", name: "Financial Assistance For The Marriage Of Daughters Of Poor Widows And Orphan Girls" },
      { externalId: "famtw", name: "Financial Assistance for Marriage for the Construction Workers" },
      { externalId: "fawdsddaw", name: "Widow Daughter Marriage Scheme" },
    ],
  },
  {
    id: "q20",
    query:
      "My daughter is a poor student in Rajasthan and needs a free bicycle to travel to school.",
    profile: {
      searchQuery:
        "free bicycle for girl students, cycle distribution scheme",
      state: "rajasthan",
      primaryIntent: "student",
      educationLevel: "school",
      gender: "female",
    },
    relevant: [
      { externalId: "akvkckcvy", name: "Bicycle Distribution Scheme for Girl Students of Economically Weaker Section" },
      { externalId: "dccs", name: "Devnarayan Chhatra Cycle Scheme" },
      { externalId: "fbdsvgac", name: "Free Bicycle Distribution to Students of Vimukt, Ghumantu and Ardhghumantu Communities" },
    ],
  },
  {
    id: "q21",
    query:
      "I need a working women's hostel facility in Puducherry.",
    profile: {
      searchQuery:
        "working women hostel, girls hostel facility",
      state: "unknown",
      primaryIntent: "housing",
      gender: "female",
    },
    relevant: [
      { externalId: "ghfwwgs", name: "Government Hostel for Working Women/ Girl Students" },
      { externalId: "wwhh", name: "Working Women Hostel" },
      { externalId: "gwwh", name: "Government Working Women’s Hostel" },
      { externalId: "snwwh", name: "Sakhi Niwas - Working Women's Hostel" },
    ],
  },
  {
    id: "q22",
    query:
      "I have 80% disability and need a monthly disability pension.",
    profile: {
      searchQuery:
        "disability pension, monthly pension for persons with disability",
      state: "unknown",
      primaryIntent: "disability",
    },
    relevant: [
      { externalId: "igndps", name: "Indira Gandhi National Disability Pension Scheme" },
      { externalId: "igndpsp", name: "Indira Gandhi National Disability Pension Scheme (Punjab)" },
      { externalId: "igndpsm", name: "Indira Gandhi National Disability Pension Scheme (Maharashtra)" },
      { externalId: "igndpsb", name: "Indira Gandhi National Disability Pension Scheme- Bihar" },
    ],
  },
  {
    id: "q23",
    query:
      "I need an artificial limb and assistive devices for a person with disability.",
    profile: {
      searchQuery:
        "artificial limb, assistive devices, aids and appliances for disabled persons",
      state: "unknown",
      primaryIntent: "disability",
    },
    relevant: [
      { externalId: "sadppfaa", name: "Scheme Of Assistance To Disabled Persons For Purchase/Fitting Of Aids/Appliances" },
      { externalId: "alaes", name: "Artificial Limbs/Assistive Equipments Scheme" },
      { externalId: "aladss", name: "Artificial Limbs and Assistive Devices Supply Scheme" },
      { externalId: "daaa", name: "Disability Aids and Appliances - Telangana" },
      { externalId: "spadap", name: "Supply of Prosthetic Appliances to Differently Abled Persons" },
    ],
  },
  {
    id: "q24",
    query:
      "My husband was a fisherman in Gujarat and died in an accident at sea. I need financial assistance.",
    profile: {
      searchQuery:
        "financial assistance for family of deceased fisherman, accidental death relief, fisheries accident insurance",
      state: "gujarat",
      primaryIntent: "death",
      occupation: "worker",
    },
    relevant: [
      { externalId: "fars", name: "Fishermen Accident Relief Scheme" },
      { externalId: "gaisguj1", name: "Group Accident Insurance Scheme under PMMSY: Accidental death or Permanent Total Disability Gujarat" },
      { externalId: "pmmsy", name: "Pradhan Mantri Matsya Sampada Yojana" },
    ],
  },
  {
    id: "q25",
    query:
      "I need a loan to buy a buffalo and set up a small dairy farm.",
    profile: {
      searchQuery:
        "dairy loan, milch animal loan, animal husbandry loan, kisan credit card",
      state: "unknown",
      primaryIntent: "loan",
      occupation: "farmer",
    },
    relevant: [
      { externalId: "kccp", name: "Kisan Credit Card (Pashupalan)" },
      { externalId: "ssieemaf", name: "Scheme For Subsidy On Interest For Establishment Of 1 To 20 Milch Animal Farm" },
      { externalId: "mddpu", name: "Mahila Dairy Vikas Pariyojana - Uttarakhand" },
      { externalId: "seh-tmdummapuy", name: "Scheme for Establishment of Hi-Tech and Mini Dairy Units under Mukhya Mantri Antyodaya Parivaar Utthan Yojana" },
    ],
  },
  {
    id: "q26",
    query:
      "I am a poor woman and need an LPG gas connection for my household.",
    profile: {
      searchQuery:
        "LPG gas connection for poor family, Ujjwala Yojana",
      state: "unknown",
      primaryIntent: "unknown",
      gender: "female",
    },
    relevant: [
      { externalId: "pmuy", name: "Pradhan Mantri Ujjwala Yojana" },
      { externalId: "pmuy2", name: "Pradhan Mantri Ujjwala Yojana 2.0" },
    ],
  },
  {
    id: "q27",
    query:
      "My family has a BPL ration card in Rajasthan and we need cheap wheat and food grain.",
    profile: {
      searchQuery:
        "food security, cheap wheat, ration card, free food grain",
      state: "rajasthan",
      primaryIntent: "unknown",
    },
    relevant: [
      { externalId: "waorks", name: "Wheat at One Rupee per KG Scheme (NFSA)" },
      { externalId: "nfsaraj", name: "National Food Security Scheme-Rajasthan" },
      { externalId: "pm-gkay", name: "Pradhan Mantri Garib Kalyan Anna Yojana" },
    ],
  },
  {
    id: "q28",
    query:
      "I am a construction worker and need education assistance for my children.",
    profile: {
      searchQuery:
        "education assistance for children of construction workers, scholarship for worker children",
      state: "unknown",
      primaryIntent: "scholarship",
      occupation: "worker",
    },
    relevant: [
      { externalId: "edftcw", name: "Education Assistance for the Construction Workers" },
      { externalId: "eascmpcwot", name: "Education Assistance Scholarship for the Children of Madhya Pradesh Building and Other Construction Workers: Classes 1 to 12" },
      { externalId: "faecrcw", name: "Financial Assistance for Education of Children of Registered Construction Worker" },
      { externalId: "fafeftcw", name: "Financial Assistance for Education for the Construction Workers" },
      { externalId: "easppsccwrmbocwwb", name: "Educational Assistance (Scheme for the Pre-Matric and Post-Matric Scholarship to Children of Construction Workers Registered with the MBOCWWB)" },
    ],
  },
  {
    id: "q29",
    query:
      "I work in a beedi factory and need a scholarship for my children's education.",
    profile: {
      searchQuery:
        "education assistance for children of beedi workers, scholarship for beedi worker children",
      state: "unknown",
      primaryIntent: "scholarship",
      occupation: "worker",
    },
    relevant: [
      { externalId: "faewbcilw-ppm", name: "Financial Assistance for Education to the Wards of Beedi/Cine/IOMC/LSDM Workers – Pre & Post-Matric" },
    ],
  },
  {
    id: "q30",
    query:
      "I am an educated unemployed youth and need an unemployment allowance.",
    profile: {
      searchQuery:
        "unemployment allowance for educated youth, berojgari bhatta",
      state: "unknown",
      primaryIntent: "unemployed",
      occupation: "unemployed",
    },
    relevant: [
      { externalId: "ueas", name: "Unemployment Allowance for the Educated Unemployed Youth Scheme" },
      { externalId: "uea", name: "Unemployment Allowance" },
      { externalId: "bby", name: "Berojgari Bhatta Yojna" },
      { externalId: "uas", name: "Unemployment Allowance Scheme" },
    ],
  },
];
