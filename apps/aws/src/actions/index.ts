import { ActionError, defineAction } from "astro:actions";
import { z } from "astro:schema";
import { getDb, leads, divisions, bridgeDatabaseEnv } from "@pmg/db";
import { eq } from "@pmg/db";
import { checkBotProtection } from "@pmg/utils/bot-protection";
import {
  sendEmail,
  AdminNewLeadEmail,
  AutoReplyEmail,
  resolveBrandEmailConfig,
  toResendConfig,
} from "@pmg/emails";
import * as React from "react";

const AWS_WHATSAPP = "27740491433";

function dbFailureNote(dbSaved: boolean) {
  return !dbSaved
    ? "\n\n⚠️ NOTE: This lead was NOT saved to the database due to a technical error."
    : "";
}

export const server = {
  submitContact: defineAction({
    accept: "form",
    input: z.object({
      name: z.string().min(1, "Name is required"),
      email: z.string().email("Keep it valid"),
      subject: z.string().min(1, "Subject is required"),
      message: z.string().min(1, "Message is required"),
      _company_url: z.string().optional().or(z.literal("")).nullable(),
      _loadedAt: z.string().optional().or(z.literal("")).nullable(),
      _turnstile: z.string().optional().or(z.literal("")).nullable(),
    }),
    handler: async (input) => {
      try {
        // ── Bot protection ──────────────────────────────────────────
        const botCheck = await checkBotProtection({
          honeypot: input._company_url,
          loadedAt: input._loadedAt,
          turnstile: input._turnstile,
          honeypotFieldName: "_company_url",
          successMessage: "Submission received.",
        });
        if (botCheck.blocked) return botCheck.response!;

        const env = import.meta.env as Record<string, string | undefined>;
        bridgeDatabaseEnv(env);

        const brand = resolveBrandEmailConfig("aws", env);
        let dbSaved = false;
        let isUpdate = false;

        try {
          const db = getDb();
          const [awsDivision] = await db
            .select({ id: divisions.id })
            .from(divisions)
            .where(eq(divisions.name, "Apex Web Solutions"))
            .limit(1);

          const existingLead = await db.query.leads.findFirst({
            where: (cols, { and, eq }) =>
              and(
                eq(cols.email, input.email),
                eq(cols.divisionId, awsDivision?.id ?? null),
              ),
          });

          if (existingLead) {
            isUpdate = true;
            await db
              .update(leads)
              .set({
                name: input.name,
                message: input.message,
                serviceInterest: input.subject,
                updatedAt: new Date(),
              })
              .where(eq(leads.id, existingLead.id));
          } else {
            await db.insert(leads).values({
              name: input.name,
              email: input.email,
              message: input.message,
              serviceInterest: input.subject,
              source: "aws",
              status: "new",
              divisionId: awsDivision?.id ?? null,
            });
          }
          dbSaved = true;
        } catch (dbErr) {
          console.error("[submitContact] Database persistence failed:", dbErr);
        }

        if (brand.apiKey) {
          const resendConfig = toResendConfig(brand);
          const messageBody = `${input.message}${dbFailureNote(dbSaved)}`;

          const adminResult = await sendEmail(resendConfig, {
            to: brand.adminEmail,
            subject: `${isUpdate ? "[UPDATE] " : "[NEW LEAD] "} Contact Inquiry: ${input.subject}`,
            replyTo: input.email,
            react: React.createElement(AdminNewLeadEmail, {
              name: input.name,
              email: input.email,
              package_name: input.subject,
              package_price: "N/A",
              package_type: "Contact Form",
              message: messageBody,
              companyName: brand.companyName,
              primaryColor: brand.primaryColor,
              websiteUrl: brand.websiteUrl,
              logoUrl: brand.logoUrl,
            }),
          });

          if (adminResult.error) {
            console.error(
              "[submitContact] Admin email failed:",
              adminResult.error.message,
            );
          }

          const autoReplyResult = await sendEmail(resendConfig, {
            to: input.email,
            subject: `We've received your enquiry - ${brand.companyName}`,
            react: React.createElement(AutoReplyEmail, {
              name: input.name,
              whatsappNumber: AWS_WHATSAPP,
              companyName: brand.companyName,
              primaryColor: brand.primaryColor,
              websiteUrl: brand.websiteUrl,
              logoUrl: brand.logoUrl,
            }),
          });

          if (autoReplyResult.error) {
            console.error(
              "[submitContact] Auto-reply failed:",
              autoReplyResult.error.message,
            );
          }
        } else {
          console.error("[submitContact] AWS_RESEND_API_KEY is not configured");
        }

        return {
          success: true,
          message: dbSaved
            ? "Enquiry sent successfully."
            : "Enquiry received (Notifications sent, DB save pending).",
        };
      } catch (error) {
        console.error("[submitContact] FATAL ERROR:", error);
        return { success: false, error: (error as Error).message };
      }
    },
  }),

  bookService: defineAction({
    accept: "form",
    input: z.object({
      name: z.string().min(1, "Name is required"),
      email: z.string().email("Valid email required"),
      phone: z.string().min(7, "Phone number is required"),
      package: z.string().min(1, "Package is required"),
      price: z.string().min(1, "Price is required"),
      type: z.string().min(1, "Type is required"),
      _company_url: z.string().optional().or(z.literal("")).nullable(),
      _loadedAt: z.string().optional().or(z.literal("")).nullable(),
      _turnstile: z.string().optional().or(z.literal("")).nullable(),
    }),
    handler: async (input) => {
      try {
        // ── Bot protection ──────────────────────────────────────────
        const botCheck = await checkBotProtection({
          honeypot: input._company_url,
          loadedAt: input._loadedAt,
          turnstile: input._turnstile,
          honeypotFieldName: "_company_url",
          successMessage: "Submission received.",
        });
        if (botCheck.blocked) return botCheck.response!;

        const env = import.meta.env as Record<string, string | undefined>;
        bridgeDatabaseEnv(env);

        const brand = resolveBrandEmailConfig("aws", env);
        let dbSaved = false;
        let isUpdate = false;
        const bookingMessage = `Booking for: ${input.package} (${input.price} ${input.type})`;

        try {
          const db = getDb();
          const [awsDivision] = await db
            .select({ id: divisions.id })
            .from(divisions)
            .where(eq(divisions.name, "Apex Web Solutions"))
            .limit(1);

          const existingLead = await db.query.leads.findFirst({
            where: (cols, { and, or, eq }) =>
              and(
                eq(cols.divisionId, awsDivision?.id ?? null),
                or(eq(cols.email, input.email), eq(cols.phone, input.phone)),
              ),
          });

          if (existingLead) {
            isUpdate = true;
            await db
              .update(leads)
              .set({
                name: input.name,
                email: input.email,
                phone: input.phone,
                message: bookingMessage,
                serviceInterest: input.package,
                updatedAt: new Date(),
              })
              .where(eq(leads.id, existingLead.id));
          } else {
            await db.insert(leads).values({
              name: input.name,
              email: input.email,
              phone: input.phone,
              message: bookingMessage,
              serviceInterest: input.package,
              source: "aws",
              status: "new",
              divisionId: awsDivision?.id ?? null,
            });
          }
          dbSaved = true;
        } catch (dbErr) {
          console.error("[bookService] Database persistence failed:", dbErr);
        }

        if (brand.apiKey) {
          const resendConfig = toResendConfig(brand);
          const messageBody = `${bookingMessage}${dbFailureNote(dbSaved)}`;

          const adminResult = await sendEmail(resendConfig, {
            to: brand.adminEmail,
            subject: `${isUpdate ? "[UPDATE] " : "[NEW LEAD] "} Booking Request: ${input.package}`,
            replyTo: input.email,
            react: React.createElement(AdminNewLeadEmail, {
              name: input.name,
              email: input.email,
              phone: input.phone,
              package_name: input.package,
              package_price: input.price,
              package_type: input.type,
              message: messageBody,
              companyName: brand.companyName,
              primaryColor: brand.primaryColor,
              websiteUrl: brand.websiteUrl,
              logoUrl: brand.logoUrl,
            }),
          });

          if (adminResult.error) {
            console.error(
              "[bookService] Admin email failed:",
              adminResult.error.message,
            );
          }

          const autoReplyResult = await sendEmail(resendConfig, {
            to: input.email,
            subject: `Booking Confirmation - ${brand.companyName}`,
            react: React.createElement(AutoReplyEmail, {
              name: input.name,
              whatsappNumber: AWS_WHATSAPP,
              companyName: brand.companyName,
              primaryColor: brand.primaryColor,
              websiteUrl: brand.websiteUrl,
              logoUrl: brand.logoUrl,
            }),
          });

          if (autoReplyResult.error) {
            console.error(
              "[bookService] Auto-reply failed:",
              autoReplyResult.error.message,
            );
          }
        } else {
          console.error("[bookService] AWS_RESEND_API_KEY is not configured");
        }

        return {
          success: true,
          message: dbSaved
            ? "Booking saved and notifications sent."
            : "Booking received (Notifications sent, DB save pending).",
        };
      } catch (error) {
        console.error("[bookService] FATAL ERROR:", error);
        return { success: false, error: (error as Error).message };
      }
    },
  }),

  submitOnboarding: defineAction({
    accept: "form",
    input: z.object({
      contactName: z.string().min(1, "Contact person name is required"),
      companyName: z.string().min(1, "Business or company name is required"),
      email: z.string().email("Please enter a valid email address"),
      phone: z.string().min(7, "Please enter a valid phone number"),
      registrationNumber: z.string().optional().or(z.literal("")).nullable(),
      notes: z.string().optional().or(z.literal("")).nullable(),
      leadId: z.string().optional().or(z.literal("")).nullable(),
      _company_url: z.string().optional().or(z.literal("")).nullable(),
      _loadedAt: z.string().optional().or(z.literal("")).nullable(),
      _turnstile: z.string().optional().or(z.literal("")).nullable(),
    }),
    handler: async (input) => {
      try {
        // ── Bot protection ──────────────────────────────────────────
        const botCheck = await checkBotProtection({
          honeypot: input._company_url,
          loadedAt: input._loadedAt,
          turnstile: input._turnstile,
          honeypotFieldName: "_company_url",
          successMessage: "Onboarding submitted successfully.",
        });
        if (botCheck.blocked) return botCheck.response!;

        const env = import.meta.env as Record<string, string | undefined>;
        bridgeDatabaseEnv(env);

        const brand = resolveBrandEmailConfig("aws", env);
        let dbSaved = false;

        try {
          const db = getDb();
          const [awsDivision] = await db
            .select({ id: divisions.id })
            .from(divisions)
            .where(eq(divisions.name, "Apex Web Solutions"))
            .limit(1);

          const { clientOnboardings } = await import("@pmg/db");

          await db.insert(clientOnboardings).values({
            contactName: input.contactName,
            companyName: input.companyName,
            email: input.email,
            phone: input.phone,
            registrationNumber: input.registrationNumber || null,
            notes: input.notes || null,
            divisionId: awsDivision?.id ?? null,
            leadId: input.leadId || null,
            status: "pending",
          });

          dbSaved = true;
        } catch (dbErr) {
          console.error(
            "[submitOnboarding] Database persistence failed:",
            dbErr,
          );
        }

        if (brand.apiKey) {
          const resendConfig = toResendConfig(brand);
          const {
            AdminOnboardingNotificationEmail,
            ClientOnboardingConfirmationEmail,
          } = await import("@pmg/emails");

          try {
            // 1. Admin Alert
            await sendEmail(resendConfig, {
              to: brand.adminEmail,
              subject: `🚀 New AWS Client Onboarding: ${input.companyName} (${input.contactName})`,
              replyTo: input.email,
              react: React.createElement(AdminOnboardingNotificationEmail, {
                contactName: input.contactName,
                clientCompanyName: input.companyName,
                email: input.email,
                phone: input.phone,
                registrationNumber: input.registrationNumber || undefined,
                divisionName: "Apex Web Solutions",
                notes: input.notes || undefined,
                adminReviewUrl:
                  "https://admin.playhousemedia.co.za/relationships/onboarding",
                companyName: brand.companyName,
                primaryColor: brand.primaryColor,
                websiteUrl: brand.websiteUrl,
                logoUrl: brand.logoUrl,
              }),
            });

            // 2. Client Confirmation
            await sendEmail(resendConfig, {
              to: input.email,
              subject: `Account Setup Received - ${brand.companyName}`,
              replyTo: brand.adminEmail,
              react: React.createElement(ClientOnboardingConfirmationEmail, {
                contactName: input.contactName,
                clientCompanyName: input.companyName,
                email: input.email,
                phone: input.phone,
                whatsappNumber: AWS_WHATSAPP,
                companyName: brand.companyName,
                primaryColor: brand.primaryColor,
                websiteUrl: brand.websiteUrl,
                logoUrl: brand.logoUrl,
              }),
            });
          } catch (emailErr) {
            console.error(
              "[submitOnboarding] Email dispatch failed:",
              emailErr,
            );
          }
        }

        return {
          success: true,
          message: dbSaved
            ? "Your business profile has been submitted successfully!"
            : "Submission received. We will follow up shortly.",
        };
      } catch (error) {
        console.error("[submitOnboarding] FATAL ERROR:", error);
        return { success: false, error: (error as Error).message };
      }
    },
  }),

  joinWaitlist: defineAction({
    accept: "form",
    input: z.object({
      email: z.string().email("Please enter a valid email address."),
      _company_url: z.string().optional().or(z.literal("")).nullable(),
      _loadedAt: z.string().optional().or(z.literal("")).nullable(),
      _turnstile: z.string().optional().or(z.literal("")).nullable(),
    }),
    handler: async (input) => {
      const botCheck = await checkBotProtection({
        honeypot: input._company_url,
        loadedAt: input._loadedAt,
        turnstile: input._turnstile,
        honeypotFieldName: "_company_url",
        successMessage: "You're on the list! We'll be in touch.",
      });
      if (botCheck.blocked) {
        if (input._company_url) return botCheck.response!;
        throw new ActionError({
          code: "BAD_REQUEST",
          message:
            botCheck.response?.message ||
            "Bot verification failed. Please refresh and try again.",
        });
      }

      const env = import.meta.env as Record<string, string | undefined>;
      bridgeDatabaseEnv(env);
      const brand = resolveBrandEmailConfig("aws", env);
      let dbSaved = false;

      try {
        const db = getDb();
        const [awsDivision] = await db
          .select({ id: divisions.id })
          .from(divisions)
          .where(eq(divisions.name, "Apex Web Solutions"))
          .limit(1);

        const existingLead = await db.query.leads.findFirst({
          where: (cols, { and, eq }) =>
            and(
              eq(cols.email, input.email),
              eq(cols.divisionId, awsDivision?.id ?? null),
            ),
        });

        if (!existingLead) {
          await db.insert(leads).values({
            name: input.email.split("@")[0] || "Waitlist Subscriber",
            email: input.email,
            message: "Subscribed to launch waitlist updates.",
            serviceInterest: "Waitlist",
            source: "aws-waitlist",
            status: "new",
            divisionId: awsDivision?.id ?? null,
          });
        }
        dbSaved = true;
      } catch (dbErr) {
        console.error("[joinWaitlist] Database persistence failed:", dbErr);
      }

      if (brand.apiKey) {
        const resendConfig = toResendConfig(brand);
        const notifyResult = await sendEmail(resendConfig, {
          to: brand.adminEmail,
          subject: `[WAITLIST] New subscriber: ${input.email}`,
          replyTo: input.email,
          react: React.createElement(AdminNewLeadEmail, {
            name: input.email,
            email: input.email,
            package_name: "Waitlist",
            package_price: "N/A",
            package_type: "Newsletter / Waitlist",
            message: `Waitlist subscription from ${input.email}.${dbFailureNote(dbSaved)}`,
            companyName: brand.companyName,
            primaryColor: brand.primaryColor,
            websiteUrl: brand.websiteUrl,
            logoUrl: brand.logoUrl,
          }),
        });
        if (notifyResult.error) {
          console.error(
            "[joinWaitlist] Admin email failed:",
            notifyResult.error.message,
          );
        }
      }

      return {
        success: true,
        message: "You're on the list! We'll be in touch.",
      };
    },
  }),

  submitDiscovery: defineAction({
    accept: "form",
    input: z.object({
      companyName: z.string().min(1, "Business or project name is required."),
      email: z.string().email("A valid email address is required."),
      needs: z.enum(["New Website", "Email Only"]),
      domain: z.enum(["Yes", "No", "I need help"]),
      profile: z.enum(["Ready", "In Progress", "No"]),
      timeline: z.string().min(1, "Launch target is required."),
      notes: z.string().optional().or(z.literal("")).nullable(),
      _company_url: z.string().optional().or(z.literal("")).nullable(),
      _loadedAt: z.string().optional().or(z.literal("")).nullable(),
      _turnstile: z.string().optional().or(z.literal("")).nullable(),
    }),
    handler: async (input) => {
      const botCheck = await checkBotProtection({
        honeypot: input._company_url,
        loadedAt: input._loadedAt,
        turnstile: input._turnstile,
        honeypotFieldName: "_company_url",
        successMessage: "Discovery profile received.",
      });
      if (botCheck.blocked) {
        if (input._company_url) return botCheck.response!;
        throw new ActionError({
          code: "BAD_REQUEST",
          message:
            botCheck.response?.message ||
            "Bot verification failed. Please try again.",
        });
      }

      const env = import.meta.env as Record<string, string | undefined>;
      bridgeDatabaseEnv(env);
      const brand = resolveBrandEmailConfig("aws", env);
      let dbSaved = false;

      const summaryLines = [
        `Business / Project: ${input.companyName}`,
        `Needs: ${input.needs}`,
        `Current Domain: ${input.domain}`,
        `Company Profile: ${input.profile}`,
        `Launch Target: ${input.timeline}`,
        ...(input.notes ? [`Notes: ${input.notes}`] : []),
      ].join("\n");

      try {
        const db = getDb();
        const [awsDivision] = await db
          .select({ id: divisions.id })
          .from(divisions)
          .where(eq(divisions.name, "Apex Web Solutions"))
          .limit(1);

        await db.insert(leads).values({
          name: input.companyName,
          companyName: input.companyName,
          email: input.email,
          message: summaryLines,
          serviceInterest: input.needs,
          source: "aws-discovery",
          status: "new",
          divisionId: awsDivision?.id ?? null,
        });
        dbSaved = true;
      } catch (dbErr) {
        console.error("[submitDiscovery] Database persistence failed:", dbErr);
      }

      if (brand.apiKey) {
        const resendConfig = toResendConfig(brand);
        await sendEmail(resendConfig, {
          to: brand.adminEmail,
          subject: `[DISCOVERY] ${input.companyName} (${input.needs})`,
          replyTo: input.email,
          react: React.createElement(AdminNewLeadEmail, {
            name: input.companyName,
            email: input.email,
            package_name: input.needs,
            package_price: "Discovery",
            package_type: input.timeline,
            message: `${summaryLines}${dbFailureNote(dbSaved)}`,
            companyName: brand.companyName,
            primaryColor: brand.primaryColor,
            websiteUrl: brand.websiteUrl,
            logoUrl: brand.logoUrl,
          }),
        }).catch((err) => {
          console.error("[submitDiscovery] Admin email failed:", err);
        });

        await sendEmail(resendConfig, {
          to: input.email,
          subject: `Discovery brief received - ${brand.companyName}`,
          react: React.createElement(AutoReplyEmail, {
            name: input.companyName,
            whatsappNumber: AWS_WHATSAPP,
            companyName: brand.companyName,
            primaryColor: brand.primaryColor,
            websiteUrl: brand.websiteUrl,
            logoUrl: brand.logoUrl,
          }),
        }).catch((err) => {
          console.error("[submitDiscovery] Auto-reply failed:", err);
        });
      }

      return {
        success: true,
        message: "Discovery brief received! Expect a reply within 24 hours.",
      };
    },
  }),
};
