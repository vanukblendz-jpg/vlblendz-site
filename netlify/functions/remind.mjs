/* runs every 10 minutes: asks the site to send due reminders (day before at 20:00, morning of at 09:00, Oslo time) */
export default async (req, context) => {
  const base = (context && context.site && context.site.url) || process.env.URL || "https://vlblendz-site.netlify.app";
  const r = await fetch(base + "/api/admin/remind", { method: "POST", headers: { "content-type": "application/json", "x-admin-key": process.env.ADMIN_KEY || "" }, body: "{}" });
  console.log("remind", r.status, await r.text());
};

export const config = { schedule: "*/10 * * * *" };
