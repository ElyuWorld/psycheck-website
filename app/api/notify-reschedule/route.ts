import { formatDisplayDate } from "@/lib/types";
import { sendAppointmentRescheduledEmail } from "@/lib/email";
import { isUuid, publicErrorMessage, requireStaff } from "@/lib/api-auth";
import { rateLimitResponse } from "@/lib/rate-limit";

export async function POST(request: Request) {
  const limited = rateLimitResponse(request, 20, 60_000);
  if (limited) {
    return limited;
  }

  const auth = await requireStaff(request);
  if ("error" in auth) {
    return auth.error;
  }

  let body: { appointmentId?: string };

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

  if (appointment.status !== "Rescheduled") {
    return Response.json(
      { error: "Email is sent only after an appointment is rescheduled." },
      { status: 400 }
    );
  }

  try {
    await sendAppointmentRescheduledEmail({
      studentName: appointment.student_name,
      studentEmail: appointment.email,
      appointmentType: appointment.appointment_type,
      date: formatDisplayDate(String(appointment.preferred_date).slice(0, 10)),
      time: appointment.preferred_time,
      mode: appointment.mode,
      meetingLink: appointment.meeting_link || undefined,
    });
  } catch (error) {
    return Response.json({ error: publicErrorMessage(error) }, { status: 500 });
  }

  return Response.json({ ok: true });
}
