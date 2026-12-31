-- Messages the user sends while agents work, and which agents have read them.
ALTER TABLE "Message" ADD COLUMN "steer" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Message" ADD COLUMN "readBy" "NodeType"[] DEFAULT ARRAY[]::"NodeType"[];
