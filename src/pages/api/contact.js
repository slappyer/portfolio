import nodemailer from "nodemailer";

export const prerender = false;

// En Vercel las variables llegan por process.env; en local (npm run dev) por import.meta.env desde .env
function env(name) {
  return process.env[name] ?? import.meta.env[name];
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" }
  });
}

function clientIp(context) {
  const forwarded = context.request.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0].trim();
  const realIp = context.request.headers.get("x-real-ip");
  if (realIp) return realIp;
  try {
    return context.clientAddress ?? "";
  } catch {
    return "";
  }
}

// Comprueba el token del captcha (Cloudflare Turnstile) contra los servidores de Cloudflare
async function verifyTurnstile(token, ip) {
  const secret = env("TURNSTILE_SECRET_KEY");
  if (!secret) {
    console.warn("TURNSTILE_SECRET_KEY no configurada: se omite la verificación del captcha.");
    return true;
  }
  if (!token) return false;

  const form = new URLSearchParams();
  form.append("secret", secret);
  form.append("response", token);
  if (ip) form.append("remoteip", ip);

  try {
    const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      body: form
    });
    const outcome = await res.json();
    if (!outcome.success) {
      console.warn("Captcha rechazado:", outcome["error-codes"]);
    }
    return outcome.success === true;
  } catch (error) {
    console.error("Error verificando el captcha:", error);
    return false;
  }
}

export async function POST(context) {
  const { request } = context;
  try {
    const body = await request.json();
    const name = (body?.name ?? "").toString().trim();
    const email = (body?.email ?? "").toString().trim();
    const service = (body?.service ?? "").toString().trim();
    const message = (body?.message ?? "").toString().trim();
    const honeypot = (body?.website ?? "").toString().trim();
    const elapsed = Number(body?.elapsed ?? 0);
    const captchaToken = (body?.captchaToken ?? "").toString();

    // Anti-spam 1: campo trampa relleno o envío en menos de 3 segundos → es un bot.
    // Se responde "ok" para que el bot no sepa que ha sido bloqueado, pero no se envía nada.
    if (honeypot || (elapsed > 0 && elapsed < 3000)) {
      console.warn("Envío bloqueado por anti-spam (campo trampa / demasiado rápido).");
      return json({ ok: true });
    }

    if (!name || !email || !service || !message) {
      return json({ ok: false, error: "Faltan campos obligatorios." }, 400);
    }

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || name.length > 120 || message.length > 5000) {
      return json({ ok: false, error: "Datos del formulario no válidos." }, 400);
    }

    // Anti-spam 2: captcha
    const captchaOk = await verifyTurnstile(captchaToken, clientIp(context));
    if (!captchaOk) {
      return json({ ok: false, code: "captcha", error: "Verificación anti-spam fallida." }, 403);
    }

    const transporter = nodemailer.createTransport({
      host: env("SMTP_HOST"),
      port: Number(env("SMTP_PORT")),
      secure: env("SMTP_SECURE") === "true",
      auth: {
        user: env("SMTP_USER"),
        pass: env("SMTP_PASS")
      }
    });

    const fromAddress = `"slappyer.com" <${env("SMTP_USER")}>`;

    // 1) Aviso interno con los datos del formulario
    await transporter.sendMail({
      from: fromAddress,
      to: env("CONTACT_TO"),
      replyTo: email,
      subject: `Nuevo contacto: ${name} - ${service}`,
      text: `Nombre: ${name}\nCorreo: ${email}\nServicio: ${service}\n\nMensaje:\n${message}`,
      html: `
        <p><strong>Nombre:</strong> ${escapeHtml(name)}</p>
        <p><strong>Correo:</strong> ${escapeHtml(email)}</p>
        <p><strong>Servicio:</strong> ${escapeHtml(service)}</p>
        <p><strong>Mensaje:</strong></p>
        <p>${escapeHtml(message).replace(/\n/g, "<br>")}</p>
      `
    });

    // 2) Respuesta automática a la persona que ha rellenado el formulario
    await transporter.sendMail({
      from: fromAddress,
      to: email,
      subject: "Gracias por contactar",
      text: `Hola ${name},\n\nGracias por contactar, estoy revisando tu propuesta.\n\nUn saludo,\nRafael`,
      html: `
        <p>Hola ${escapeHtml(name)},</p>
        <p>Gracias por contactar, estoy revisando tu propuesta.</p>
        <p>Un saludo,<br>Rafael</p>
      `
    });

    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "Content-Type": "application/json" }
    });
  } catch (error) {
    console.error("Error enviando email de contacto:", error);
    return new Response(JSON.stringify({ ok: false, error: "No se pudo enviar el mensaje." }), {
      status: 500,
      headers: { "Content-Type": "application/json" }
    });
  }
}
