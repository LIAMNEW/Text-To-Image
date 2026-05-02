import { Router, type IRouter } from "express";
import { GetCalibrationImagesResponse } from "@workspace/api-zod";

const router: IRouter = Router();

const MOOD_IMAGES = [
  {
    id: "onsen-japan",
    caption: "A misted Japanese onsen at dusk",
    imageUrl:
      "https://images.unsplash.com/photo-1545158535-c3f7168c28b6?w=1200&q=80&auto=format&fit=crop",
    vibe: { luxury: 0.7, social: 0.1, nature: 0.9, urban: 0.1, adventure: 0.3, calm: 0.95 },
  },
  {
    id: "berlin-club",
    caption: "Berghain at 3am, neon and smoke",
    imageUrl:
      "https://images.unsplash.com/photo-1571266028243-d220bc8a4f1d?w=1200&q=80&auto=format&fit=crop",
    vibe: { luxury: 0.3, social: 0.95, nature: 0.0, urban: 0.95, adventure: 0.7, calm: 0.05 },
  },
  {
    id: "tuscan-table",
    caption: "A Tuscan farmhouse table at golden hour",
    imageUrl:
      "https://images.unsplash.com/photo-1414235077428-338989a2e8c0?w=1200&q=80&auto=format&fit=crop",
    vibe: { luxury: 0.6, social: 0.7, nature: 0.7, urban: 0.1, adventure: 0.2, calm: 0.7 },
  },
  {
    id: "ny-rooftop",
    caption: "A New York rooftop, skyline burning",
    imageUrl:
      "https://images.unsplash.com/photo-1496588152823-86ff7695e68f?w=1200&q=80&auto=format&fit=crop",
    vibe: { luxury: 0.7, social: 0.7, nature: 0.05, urban: 0.95, adventure: 0.4, calm: 0.3 },
  },
  {
    id: "byron-surf",
    caption: "A surf shack in Byron Bay",
    imageUrl:
      "https://images.unsplash.com/photo-1502680390469-be75c86b636f?w=1200&q=80&auto=format&fit=crop",
    vibe: { luxury: 0.1, social: 0.4, nature: 0.85, urban: 0.05, adventure: 0.85, calm: 0.6 },
  },
  {
    id: "kyoto-tea",
    caption: "A tea ceremony in Kyoto, single shaft of light",
    imageUrl:
      "https://images.unsplash.com/photo-1528360983277-13d401cdc186?w=1200&q=80&auto=format&fit=crop",
    vibe: { luxury: 0.6, social: 0.2, nature: 0.4, urban: 0.3, adventure: 0.1, calm: 0.95 },
  },
  {
    id: "iceland-road",
    caption: "An empty road through Icelandic basalt",
    imageUrl:
      "https://images.unsplash.com/photo-1500382017468-9049fed747ef?w=1200&q=80&auto=format&fit=crop",
    vibe: { luxury: 0.3, social: 0.0, nature: 0.95, urban: 0.0, adventure: 0.9, calm: 0.5 },
  },
  {
    id: "marrakech-market",
    caption: "A spice market in Marrakech",
    imageUrl:
      "https://images.unsplash.com/photo-1597212618440-806262de4f6b?w=1200&q=80&auto=format&fit=crop",
    vibe: { luxury: 0.2, social: 0.8, nature: 0.1, urban: 0.7, adventure: 0.7, calm: 0.1 },
  },
  {
    id: "alps-cabin",
    caption: "A cabin under the Alps, no neighbors for miles",
    imageUrl:
      "https://images.unsplash.com/photo-1483728642387-6c3bdd6c93e5?w=1200&q=80&auto=format&fit=crop",
    vibe: { luxury: 0.5, social: 0.05, nature: 0.95, urban: 0.0, adventure: 0.6, calm: 0.85 },
  },
  {
    id: "paris-cafe",
    caption: "A Parisian café, espresso and a notebook",
    imageUrl:
      "https://images.unsplash.com/photo-1414235077428-338989a2e8c0?w=1200&q=80&auto=format&fit=crop",
    vibe: { luxury: 0.6, social: 0.4, nature: 0.1, urban: 0.85, adventure: 0.1, calm: 0.7 },
  },
  {
    id: "patagonia-trek",
    caption: "Patagonia, wind and granite",
    imageUrl:
      "https://images.unsplash.com/photo-1531176175280-33e81d77fc06?w=1200&q=80&auto=format&fit=crop",
    vibe: { luxury: 0.1, social: 0.1, nature: 0.95, urban: 0.0, adventure: 0.95, calm: 0.4 },
  },
  {
    id: "tokyo-neon",
    caption: "Tokyo at night, neon swallowing the rain",
    imageUrl:
      "https://images.unsplash.com/photo-1542051841857-5f90071e7989?w=1200&q=80&auto=format&fit=crop",
    vibe: { luxury: 0.5, social: 0.7, nature: 0.0, urban: 1.0, adventure: 0.6, calm: 0.1 },
  },
  {
    id: "amalfi-yacht",
    caption: "A wooden yacht off the Amalfi coast",
    imageUrl:
      "https://images.unsplash.com/photo-1502780402662-acc01917cf18?w=1200&q=80&auto=format&fit=crop",
    vibe: { luxury: 0.95, social: 0.5, nature: 0.6, urban: 0.1, adventure: 0.4, calm: 0.7 },
  },
  {
    id: "ubud-villa",
    caption: "A jungle villa in Ubud, breakfast under thatch",
    imageUrl:
      "https://images.unsplash.com/photo-1537956965359-7573183d1f57?w=1200&q=80&auto=format&fit=crop",
    vibe: { luxury: 0.8, social: 0.3, nature: 0.9, urban: 0.05, adventure: 0.4, calm: 0.85 },
  },
  {
    id: "scandi-sauna",
    caption: "A Scandinavian sauna by a black lake",
    imageUrl:
      "https://images.unsplash.com/photo-1571902943202-507ec2618e8f?w=1200&q=80&auto=format&fit=crop",
    vibe: { luxury: 0.6, social: 0.2, nature: 0.85, urban: 0.05, adventure: 0.3, calm: 0.95 },
  },
];

router.get("/calibration", (_req, res) => {
  // Pick 5 random images
  const shuffled = [...MOOD_IMAGES].sort(() => Math.random() - 0.5).slice(0, 5);
  res.json(GetCalibrationImagesResponse.parse(shuffled));
});

export default router;
