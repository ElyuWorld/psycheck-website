import {
  buildAnalyticsReport,
  countRowsToValues,
} from "@/lib/analytics-report";
import { isKeptAppointment, isKeptStudent } from "@/lib/kept-records";
import { toAppointmentView } from "@/lib/types";
import { publicErrorMessage, requireStaff } from "@/lib/api-auth";
import { rateLimitResponse } from "@/lib/rate-limit";

export async function POST(request: Request) {
  const limited = rateLimitResponse(request, 10, 60_000);
  if (limited) {
    return limited;
  }

  const webhookUrl = process.env.GOOGLE_SHEETS_WEBHOOK_URL?.trim();

  if (!webhookUrl) {
    return Response.json(
      {
        error:
          "Google Sheets sync is not configured. Deploy google-apps-script/Code.gs as a web app, then add GOOGLE_SHEETS_WEBHOOK_URL.",
      },
      { status: 500 }
    );
  }

  const auth = await requireStaff(request);
  if ("error" in auth) {
    return auth.error;
  }

  const [appointmentsRes, studentsRes] = await Promise.all([
    auth.supabase.from("appointments").select("*").order("created_at", {
      ascending: false,
    }),
    auth.supabase.from("profiles").select("*").eq("role", "student"),
  ]);

  if (appointmentsRes.error) {
    return Response.json({ error: publicErrorMessage(appointmentsRes.error) }, { status: 500 });
  }

  if (studentsRes.error) {
    return Response.json({ error: publicErrorMessage(studentsRes.error) }, { status: 500 });
  }

  const students = (studentsRes.data || []).filter(isKeptStudent);
  const appointments = (appointmentsRes.data || [])
    .filter((row) => isKeptAppointment(row, students))
    .map(toAppointmentView);

  const report = buildAnalyticsReport(appointments, students.length);

  const payload = {
    secret: process.env.GOOGLE_SHEETS_WEBHOOK_SECRET || "",
    generatedAt: report.generatedAt,
    summary: countRowsToValues(report.summary, report.total),
    services: countRowsToValues(report.services, report.total),
    yearLevels: countRowsToValues(report.yearLevels, report.total),
    statuses: countRowsToValues(report.statuses, report.total),
    modes: countRowsToValues(report.modes, report.total),
    appointments: report.appointments.map((appointment) => [
      appointment.studentName,
      appointment.studentId,
      appointment.yearLevel,
      appointment.appointmentType,
      appointment.date,
      appointment.time,
      appointment.mode,
      appointment.status,
    ]),
  };

  try {
    const response = await postToAppsScript(webhookUrl, payload);
    const raw = await response.text();
    const looksLikeLogin =
      response.status === 401 ||
      response.status === 403 ||
      /accounts\.google\.com|Sign in/i.test(raw);

    if (looksLikeLogin) {
      return Response.json(
        {
          error:
            "The Apps Script web app is private. Create a new deployment: Deploy > New deployment > Web app. Execute as: Me. Who has access: Anyone (not Anyone with a Google account). Then paste the new /exec URL into GOOGLE_SHEETS_WEBHOOK_URL.",
        },
        { status: 502 }
      );
    }

    let body: { ok?: boolean; error?: string } = {};

    try {
      body = raw ? (JSON.parse(raw) as { ok?: boolean; error?: string }) : {};
    } catch {
      body = {};
    }

    if (!response.ok || body.ok === false || body.ok !== true) {
      return Response.json(
        {
          error:
            body.error === "Unauthorized"
              ? "Sheets webhook secret does not match. Set GOOGLE_SHEETS_WEBHOOK_SECRET and the Apps Script WEBHOOK_SECRET property to the same value."
              : "The Google Sheet could not be updated. Check the Apps Script web app deployment.",
        },
        { status: 502 }
      );
    }

    return Response.json({ ok: true });
  } catch (error) {
    return Response.json({ error: publicErrorMessage(error) }, { status: 500 });
  }
}

async function postToAppsScript(url: string, payload: unknown) {
  return fetch(url, {
    method: "POST",
    headers: { "Content-Type": "text/plain;charset=utf-8" },
    body: JSON.stringify(payload),
    redirect: "follow",
  });
}
