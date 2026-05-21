import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

async function main() {
  console.log("🌱 Starting database seed...");

  // 1. Clear existing data (in reverse dependency order)
  await prisma.videoClient.deleteMany();
  await prisma.videoActor.deleteMany();
  await prisma.kPI.deleteMany();
  await prisma.video.deleteMany();
  await prisma.actor.deleteMany();
  await prisma.client.deleteMany();
  await prisma.geoZone.deleteMany();
  await prisma.uSP.deleteMany();

  console.log("✓ Cleared existing data");

  // 2. Create USP (Unique Selling Propositions)
  const usps = await prisma.uSP.createMany({
    data: [
      {
        label: "Risparmio economico",
        description:
          "Focus sul prezzo conveniente e risparmio di denaro per il cliente",
      },
      {
        label: "Urgenza/Scadenza",
        description:
          "Crea senso di urgenza con offerte a tempo limitato o promozioni in scadenza",
      },
      {
        label: "Qualità/Durabilità",
        description:
          "Evidenzia la qualità superiore e la durabilità nel tempo del prodotto",
      },
      {
        label: "Sostenibilità",
        description:
          "Focus su materiali ecologici, efficienza energetica e responsabilità ambientale",
      },
      {
        label: "Innovazione",
        description:
          "Sottolinea tecnologie innovative e soluzioni moderne nel prodotto",
      },
      {
        label: "Sicurezza/Protezione",
        description:
          "Enfatizza sicurezza della casa, protezione della famiglia, isolamento acustico",
      },
      {
        label: "Estetica/Design",
        description:
          "Focus su bellezza visiva, design moderno e miglioramento estetico della casa",
      },
      {
        label: "Comfort/Benessere",
        description:
          "Sottolinea il comfort abitativo, benessere termico e qualità della vita",
      },
      {
        label: "Facilità d'uso",
        description:
          "Focus sulla semplicità di installazione, manutenzione e uso del prodotto",
      },
      {
        label: "Garanzia/Affidabilità",
        description:
          "Evidenzia garanzie, certificazioni e affidabilità del brand e del prodotto",
      },
    ],
  });
  console.log(`✓ Created ${usps.count} USP entries`);

  // 3. Create test Actors
  const actors = await prisma.actor.createMany({
    data: [
      {
        name: "Marco Rossi",
        gender: "M",
        region: "Nord",
      },
      {
        name: "Elena Verdi",
        gender: "F",
        region: "Nord",
      },
      {
        name: "Giovanni Bianchi",
        gender: "M",
        region: "Nord",
      },
      {
        name: "Francesca Rossi",
        gender: "F",
        region: "Centro",
      },
      {
        name: "Andrea Moretti",
        gender: "M",
        region: "Centro",
      },
      {
        name: "Giulia Ferrari",
        gender: "F",
        region: "Nord",
      },
      {
        name: "Paolo Romano",
        gender: "M",
        region: "Sud",
      },
      {
        name: "Sofia De Luca",
        gender: "F",
        region: "Sud",
      },
    ],
  });
  console.log(`✓ Created ${actors.count} test actors`);

  // 4. Create GeoZones with overlapping coverage
  const geoZones = await prisma.geoZone.createMany({
    data: [
      {
        label: "Milano (raggio 50km)",
        latitude: 45.4642,
        longitude: 9.19,
        radiusKm: 50,
      },
      {
        label: "Monza (raggio 40km)",
        latitude: 45.5831,
        longitude: 9.2711,
        radiusKm: 40,
      },
      {
        label: "Como (raggio 30km)",
        latitude: 45.8089,
        longitude: 9.0869,
        radiusKm: 30,
      },
      {
        label: "Torino (raggio 50km)",
        latitude: 45.0703,
        longitude: 7.6869,
        radiusKm: 50,
      },
      {
        label: "Venezia (raggio 40km)",
        latitude: 45.4408,
        longitude: 12.3155,
        radiusKm: 40,
      },
      {
        label: "Roma (raggio 60km)",
        latitude: 41.9028,
        longitude: 12.4964,
        radiusKm: 60,
      },
    ],
  });
  console.log(`✓ Created ${geoZones.count} test geo zones`);

  // 5. Create test Clients (with overlapping zones)
  const allGeoZones = await prisma.geoZone.findMany();
  const clients = await prisma.client.createMany({
    data: [
      {
        name: "Client Milano North",
        metaAdAccountId: "act_123456789012345",
        geoZoneId: allGeoZones[0].id,
      },
      {
        name: "Client Monza",
        metaAdAccountId: "act_234567890123456",
        geoZoneId: allGeoZones[1].id,
      },
      {
        name: "Client Como",
        metaAdAccountId: "act_345678901234567",
        geoZoneId: allGeoZones[2].id,
      },
      {
        name: "Client Torino",
        metaAdAccountId: "act_456789012345678",
        geoZoneId: allGeoZones[3].id,
      },
      {
        name: "Client Venezia",
        metaAdAccountId: "act_567890123456789",
        geoZoneId: allGeoZones[4].id,
      },
      {
        name: "Client Roma Center",
        metaAdAccountId: "act_678901234567890",
        geoZoneId: allGeoZones[5].id,
      },
    ],
  });
  console.log(`✓ Created ${clients.count} test clients`);

  console.log("\n✅ Database seed completed successfully!");
  console.log(`\nSummary:`);
  console.log(`  - USP entries: ${usps.count}`);
  console.log(`  - Actors: ${actors.count}`);
  console.log(`  - GeoZones: ${geoZones.count}`);
  console.log(`  - Clients: ${clients.count}`);
}

main()
  .catch((e) => {
    console.error("❌ Seed failed:", e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
