window.WEBGIS_CONFIG = {
  // auto = coba API/PostGIS lebih dulu, lalu fallback ke GeoJSON lokal.
  dataMode: "auto",

  apiBase: "/api",
  martinBase: "/tiles",
  rasterBase: "/raster",

  map: {
    center: [110.3695, -7.7956],
    zoom: 13,
    minZoom: 10,
    maxZoom: 20
  },

  // Source IDs Martin mengikuti catalog runtime; schema gis tidak dipakai sebagai prefix source ID.
  vectorSources: {
    roads: "roads",
    occurrence: "species_occurrence",
    hsi: "hsi_class",
    change: "habitat_change"
  },

  // Rencana survei lapangan v02 (dokumen "Rencana Skema Survei Lapangan", Des 2026).
  // Ubah di sini bila pembagian tim/hari berubah setelah reconnaissance.
  surveyPlan: {
    teams: {
      A: { 2: ["V3-010","V3-011","V3-017","V3-006"], 3: ["V3-014","V3-005","V3-003","V3-020"], 4: ["V3-016","V3-029","V3-013","V3-028"], 5: ["V3-002","V3-030","V3-015"] },
      B: { 2: ["V3-009","V3-012","V3-001","V3-004"], 3: ["V3-007","V3-008","V3-019","V3-026"], 4: ["V3-027","V3-025","V3-024","V3-023"], 5: ["V3-022","V3-018","V3-021"] }
    },
    // Hitung kelelawar saat senja (modul purposive, tidak diuji terhadap HSI)
    batSites: { "V3-010": 2, "V3-020": 3, "V3-011": 4, "V3-001": 2, "V3-004": 3, "V3-009": 4 },
    // Kunjungan ulang malam Hari 6 (candidate non-detection)
    revisitSites: ["V3-021","V3-022","V3-023","V3-024","V3-025","V3-026","V3-027","V3-028"],
    // Effort standar minimum per taksa (menit total orang)
    effortDefaults: { Burung: 10, Reptil: 60, Amfibi: 60, Mamalia: 20, Kelelawar: 45 }
  },

  localFallback: {
    sites: "data/sites.geojson",
    aoi: "data/aoi.geojson",
    roads: "data/roads.geojson",
    occurrence: "data/occurrence.geojson",
    hsi: "data/hsi_classes.geojson",
    change: "data/habitat_change.geojson"
  }
};
