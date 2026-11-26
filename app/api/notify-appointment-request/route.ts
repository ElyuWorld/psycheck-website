import { formatDisplayDate } from "@/lib/types";
import { isParsuStudentEmail } from "@/lib/parsu-email";
import {
  sendAppointmentRequestedEmail,
  sendReferralNotificationEmail,
} from "@/lib/email";
import { isUuid, publicErrorMessage, requireUser } from "@/lib/api-auth";
import { rateLimitResponse } from "@/lib/rate-limit";
import { sanitizeEmail, sanitizeText } from "@/lib/sanitize";

type ReferralPayload = {
  name?: string;
  email?: string;
};

export async function POST(request: Request) {
  const limited = rateLimitResponse(request, 8, 60_000);
  if (limited) {
    return limited;
  }

  const auth = await requireUser(request);
  if ("error" in auth) {
    return auth.error;
  }

  let body: { appointmentId?: string; referral?: ReferralPayload };

  try {
    body = await request.json();
  } catch {
    return Response.json({ error: "Invalid request body" }, { status: 400 });
  }

  const appointmentId = body.appointmentId?.trim() || "";

  if (!isUuid(appointmentId)) {
    return Response.json({ error: "Missing appointment id" }, { status: 400 });
  }

  const { data: appointment, error: appointmentError } = await auth.supabase
    .from("appointments")
    .select("*")
    .eq("id", appointmentId)
    .single();

  if (appointmentError || !appointment) {
    return Response.json({ error: "Appointment not found" }, { status: 404 });
  }

  if (appointment.student_user_id !== auth.user.id) {
    return Response.json({ error: "Forbidden" }, { status: 403 });
  }

  const details = {
    studentName: appointment.student_name,
    studentEmail: appointment.email,
    appointmentType: appointment.appointment_type,
    date: formatDisplayDate(String(appointment.preferred_date).slice(0, 10)),
    time: appointment.preferred_time,
    mode: appointment.mode,
  };

  try {
    await sendAppointmentRequestedEmail(details);
  } catch (error) {
    return Response.json({ error: publicErrorMessage(error) }, { status: 500 });
  }

  const isReferral = appointment.appointment_type === "Referral";
  const referredName = sanitizeText(body.referral?.name, 120);
  const referredEmail = sanitizeEmail(body.referral?.email);

  if (!isReferral || !referredName || !referredEmail) {
    return Response.json({ ok: true, referredEmailed: false });
  }

  if (!isParsuStudentEmail(referredEmail)) {
    return Response.json({
      ok: true,
      referredEmailed: false,
      referredEmailError:
        "The referred student email must end with .pbox@parsu.edu.ph.",
    });
  }

  try {
    await sendReferralNotificationEmail({
      referredName,
      referredEmail,
      referrerName: appointment.student_name,
    });
  } catch (error) {
    return Response.json({
      ok: true,
      referredEmailed: false,
      referredEmailError: publicErrorMessage(error),
    });
  }

  return Response.json({ ok: true, referredEmailed: true });
}
