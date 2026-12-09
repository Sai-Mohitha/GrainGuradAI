export interface GuidelineDocument {
  id: string;
  title: string;
  source: string;
  grain_scope: 'Wheat' | 'Rice' | 'General';
  category: string;
  content: string;
}

export const VERIFIED_GUIDELINES: GuidelineDocument[] = [
  {
    id: 'FAO-WHEAT-01',
    title: 'Safe Moisture & Equilibrium Humidity Thresholds for Stored Wheat',
    source: 'FAO Agricultural Services Bulletin 109 — Grain Storage Techniques & ASABE D245.6',
    grain_scope: 'Wheat',
    category: 'Moisture Management',
    content:
      'For medium-to-long-term bulk wheat storage (greater than 6 months), grain moisture content must be maintained at or below 12.5% to 13.0% wet basis, corresponding to an intergranular equilibrium relative humidity (ERH) below 65% at 25°C. Moisture levels between 13.2% and 14.5% place wheat in a warning window where xerophilic storage fungi (Aspergillus glaucus group) begin slow germination over weeks. Above 14.5% moisture—especially when grain temperature exceeds 28°C—fungal respiration accelerates sharply, causing self-heating, caking, musty odors, and germinative loss. Corrective steps include mechanical drying or ambient cool-air aeration when outside relative humidity is at least 10% below equilibrium levels.',
  },
  {
    id: 'IRRI-RICE-02',
    title: 'Paddy & Milled Rice Storage Moisture, Temperature, and Quality Limits',
    source: 'IRRI Postharvest Rice Knowledge Bank & FCI Storage Operations Manual',
    grain_scope: 'Rice',
    category: 'Moisture Management',
    content:
      'Rough rice (paddy) stored for 3 to 6 months should remain at or below 13.5% to 14.0% moisture content (and at or below 12.5% for milled white or parboiled rice). Relative humidity inside rice godowns should stay under 65% to prevent hygroscopic moisture reabsorption during monsoon or coastal humidity surges. Paddy moisture exceeding 15.0% combined with temperatures above 30°C creates critical conditions for stack burning, yellowing of milled kernels, Penicillium/Aspergillus growth, and rapid Sitophilus oryzae (rice weevil) proliferation. Immediate dehumidification, turning of bagged stacks, or controlled low-temperature aeration is required when moisture exceeds 14.5%.',
  },
  {
    id: 'ASABE-TEMP-03',
    title: 'Thermal Management, Hot-Spot Detection, and Aeration Protocols',
    source: 'USDA Stored Grain Management Guide & ASABE Aeration Standards',
    grain_scope: 'General',
    category: 'Thermal & Aeration Control',
    content:
      'Stored grain is a strong thermal insulator; localized biological heating can form hidden hot spots even when exterior ambient temperatures are mild. Optimal storage temperatures are below 25°C for wheat and below 27°C for rice; temperatures below 15°C effectively suppress almost all stored-product insect reproduction. A rapid temperature increase exceeding 2.0°C within 24 hours without matching ambient warming is a primary indicator of active biological respiration or moisture migration. Aeration fans should be operated primarily during cool, dry night hours when ambient air temperature is at least 4°C to 5°C cooler than the grain mass and ambient RH is below 65%, avoiding intake of humid air that re-wets grain.',
  },
  {
    id: 'ICAR-CO2-04',
    title: 'Carbon Dioxide (CO₂) Respiration Monitoring as an Early Deterioration Indicator',
    source: 'ICAR-CIPHET Grain Storage Sensing Standards & Canadian Grain Commission',
    grain_scope: 'General',
    category: 'Gas & Biological Sensing',
    content:
      'Normal ambient intergranular air contains roughly 400 to 600 ppm CO₂. Because aerobic molds, yeasts, and stored-grain insects release CO₂ well before visible mold or major bulk heating reaches temperature cables, rising CO₂ is one of the earliest indicators of biological activity. Levels between 800 and 1,200 ppm signal incipient microbial or insect respiration and warrant targeted inspection and increased aeration. Concentrations exceeding 1,200 to 1,500 ppm strongly indicate active localized spoilage pockets or heavy infestation; operators should immediately probe the grain mass for localized hotspots, verify sensor calibration against ambient air, and plan corrective intervention.',
  },
  {
    id: 'FAO-COND-05',
    title: 'Condensation Prevention, Moisture Migration, and Headspace Ventilation',
    source: 'FAO Grain Storage Techniques — Moisture Migration & Psychrometrics',
    grain_scope: 'General',
    category: 'Humidity & Condensation',
    content:
      'Seasonal or diurnal temperature gradients between warm central grain and cool silo walls or roof sheets drive natural convection currents. Warm, moisture-laden air rises into the silo headspace and condenses on cool upper grain layers, creating surface crusting and localized high-moisture zones even when the bulk average moisture appears acceptable. Relative humidity persistently above 70% to 75% accelerates surface reabsorption. Preventive measures include running roof exhaust fans during dry midday hours to flush humid headspace air, equalizing grain bulk temperature within 5°C of average ambient temperature via staged aeration, and inspecting top surface layers weekly for crusting.',
  },
  {
    id: 'FCI-DUR-06',
    title: 'Storage Duration, FIFO Inventory Rotation, and Preventive Inspection Cadence',
    source: 'Food Corporation of India (FCI) Quality Control & Warehouse Management Guidelines',
    grain_scope: 'General',
    category: 'Inventory & Duration',
    content:
      'Extended storage duration progressively lowers grain viability and increases cumulative risk from latent insect eggs and slow fungal colonization. Batches stored beyond 90 to 120 days require heightened inspection cadence—moving from bi-weekly to twice-weekly physical sampling—especially if seasonal humidity rises. Warehouses must enforce First-In-First-Out (FIFO) dispatch prioritization for lots exhibiting prolonged storage duration combined with elevated moisture or temperature drift. Maintaining 1-meter perimeter alleyways, moisture-proof dunnage pallets, and clean spillage-free floors reduces cross-infestation between stacks.',
  },
  {
    id: 'ISO-VERIFY-07',
    title: 'Distinguishing Predicted Environmental Risk from Confirmed Physical Grain Spoilage',
    source: 'ISO 24333 Cereals Sampling Protocol & FAO Quality Assurance Framework',
    grain_scope: 'General',
    category: 'Inspection & Verification',
    content:
      'Automated sensor analytics and machine learning models evaluate environmental storage-condition risk—the likelihood that current temperature, humidity, moisture, and CO₂ conditions favor deterioration. A Warning or Critical ML classification does NOT by itself confirm physical grain spoilage. Before rejecting a lot or applying chemical fumigants, warehouse quality officers must collect representative composite probe samples from multiple depths (surface, center, perimeter) and verify physical indicators: off-odors, discoloration, caking, insect count per kilogram, oven/calibrated meter moisture verification, and mycotoxin screening when high moisture and heat persisted for more than 48 hours.',
  },
  {
    id: 'WHO-MYCO-08',
    title: 'Mycotoxin Risk Windows and Safe Intervention Thresholds',
    source: 'FAO/WHO Codex Alimentarius — Code of Practice for Prevention of Mycotoxin Contamination in Cereals',
    grain_scope: 'General',
    category: 'Food Safety & Mycotoxins',
    content:
      'Storage mycotoxins such as Ochratoxin A (Penicillium verrucosum in temperate wheat) and Aflatoxins (Aspergillus flavus in warm humid rice and wheat) proliferate rapidly when water activity exceeds 0.78 to 0.82 (roughly >15% grain moisture or >78% ERH) alongside temperatures above 25°C to 30°C. Because mycotoxins cannot be removed by subsequent drying once synthesized, prevention relies on keeping moisture safely below 13% for wheat and 13.5–14% for paddy rice, breaking thermal/moisture spikes within 24 hours through emergency aeration or batch drying, and segregating any visibly wetted or crusted grain layers immediately.',
  },
];
