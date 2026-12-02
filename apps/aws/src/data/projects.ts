import type { ImageMetadata } from "astro";
import oelGlobalImg from "@/assets/portfolio/oel-global.svg";
import beccasSpaImg from "@/assets/portfolio/beccas-mobile-spa.svg";
import phehlwanaGroupImg from "@/assets/portfolio/phehlwana-group.svg";
import tenderEdgeImg from "@/assets/portfolio/tender-edge-solutions.svg";
import livhuAndMusaImg from "@/assets/portfolio/livhu-and-musa-enterprise.png";
import sithembeTransportImg from "@/assets/portfolio/sithembe-transport.svg";

export interface PortfolioProject {
  title: string;
  category: string;
  description: string;
  url: string;
  image: string;
  bgImage: ImageMetadata;
}

export const projects: PortfolioProject[] = [
  {
    title: "OEL Global Services",
    category: "outsourcing and industrial logistics solutions",
    description:
      "International outsourcing, remote staffing, and industrial logistics solutions for businesses across Africa, the UK, and North America.",
    url: "https://www.oelglobalservices.com/",
    image: "bg-linear-to-br from-blue-600 to-indigo-700",
    bgImage: oelGlobalImg,
  },
  {
    title: "Becca's Mobile Spa",
    category: "Personalized Mobile Spa Services",
    description:
      "Bringing relaxation and rejuvenation to your doorstep with personalized mobile spa services, including massages, facials, and beauty treatments.",
    url: "https://beccas-mobile-spa-official-website.vercel.app/",
    image: "bg-linear-to-br from-rose-500 to-pink-600",
    bgImage: beccasSpaImg,
  },
  {
    title: "Phehlwana Group Investments",
    category: "Construction, Engineering & Facilities Management",
    description:
      "A Pretoria-based enterprise providing construction and civil engineering services alongside mechanical systems, plant hire, cleaning, and security solutions for government, corporate, and private clients.",
    url: "https://www.phehlwanagroup.co.za/",
    image: "bg-linear-to-br from-amber-600 to-orange-800",
    bgImage: phehlwanaGroupImg,
  },
  {
    title: "Tender Edge Solutions",
    category: "Tendering and Procurement Services",
    description:
      "Specializing in tendering and procurement services, Tender Edge Solutions helps businesses navigate the complexities of government and private sector tenders to secure lucrative contracts.",
    url: "https://tenderedgesolutions.co.za/",
    image: "bg-linear-to-br from-cyan-600 to-blue-800",
    bgImage: tenderEdgeImg,
  },
  {
    title: "Livhu & Musa Enterprise",
    category: "Civil Construction and Infrastructure Development",
    description:
      "A Level 1 B-BBEE certified civil projects company based in Centurion, specializing in architectural spaces and infrastructure solutions for future development.",
    url: "https://www.livhuandmusa.co.za/",
    image: "bg-linear-to-br from-emerald-600 to-teal-800",
    bgImage: livhuAndMusaImg,
  },
  {
    title: "Sithembe Transportation & Projects",
    category: "Transportation and Infrastructure Development",
    description:
      "A BBBEE Level 1 certified South African firm offering transportation and infrastructure development solutions, built on a foundation of quality delivery.",
    url: "https://www.sithembe.co.za/",
    image: "bg-linear-to-br from-slate-600 to-zinc-800",
    bgImage: sithembeTransportImg,
  },
];
