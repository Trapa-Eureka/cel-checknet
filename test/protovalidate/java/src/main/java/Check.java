import build.buf.protovalidate.Config;
import build.buf.protovalidate.Validator;
import build.buf.protovalidate.ValidatorFactory;
import com.google.protobuf.DescriptorProtos.FileDescriptorProto;
import com.google.protobuf.DescriptorProtos.FileDescriptorSet;
import com.google.protobuf.Descriptors.Descriptor;
import com.google.protobuf.Descriptors.FieldDescriptor;
import com.google.protobuf.Descriptors.FileDescriptor;
import com.google.protobuf.DynamicMessage;
import com.google.protobuf.ExtensionRegistry;
import com.google.protobuf.TypeRegistry;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Base64;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.stream.Collectors;

/** Reads the .proto files as descriptors, so no Java code has to be generated. Run by test-protovalidate.mjs. */
public class Check {
  static Validator validator;

  static String check(Descriptor type, String text) throws Exception {
    DynamicMessage message = DynamicMessage.newBuilder(type).setField(type.findFieldByName("text"), text).build();
    return validator.validate(message).getViolations().stream().map(v -> v.toProto().getMessage()).collect(Collectors.joining("|"));
  }

  static double timed(Descriptor type, String text) throws Exception {
    long start = System.nanoTime();
    check(type, text);
    return (System.nanoTime() - start) / 1e6;
  }

  /** One text per line, as base64 of UTF-8. */
  static List<String> texts(String file) throws Exception {
    List<String> out = new ArrayList<>();
    for (String line : Files.readString(Path.of(file)).split("\n", -1)) {
      out.add(new String(Base64.getDecoder().decode(line), StandardCharsets.UTF_8));
    }
    return out;
  }

  static String json(List<String> list) {
    return list.stream().map(s -> "\"" + s.replace("\\", "\\\\").replace("\"", "\\\"") + "\"").collect(Collectors.joining(",", "[", "]"));
  }

  public static void main(String[] args) throws Exception {
    Map<String, FileDescriptor> files = new HashMap<>();
    // buf writes every file after the files that it imports.
    for (FileDescriptorProto proto : FileDescriptorSet.parseFrom(Files.readAllBytes(Path.of("descriptors.binpb"))).getFileList()) {
      FileDescriptor[] imports = proto.getDependencyList().stream().map(files::get).toArray(FileDescriptor[]::new);
      files.put(proto.getName(), FileDescriptor.buildFrom(proto, imports));
    }
    FieldDescriptor rule = files.get("checknet/spam.proto").findExtensionByName("not_spam");
    ExtensionRegistry extensions = ExtensionRegistry.newInstance();
    extensions.add(rule);
    TypeRegistry types = TypeRegistry.newBuilder().add(rule.getContainingType()).build();
    validator = ValidatorFactory.newBuilder().withConfig(Config.newBuilder().setExtensionRegistry(extensions).setTypeRegistry(types).build()).build();

    Descriptor comment = files.get("comment.proto").findMessageTypeByName("Comment");
    Descriptor unchecked = files.get("comment.proto").findMessageTypeByName("Unchecked");
    double first = timed(comment, "hi");
    List<String> answers = new ArrayList<>();
    List<String> off = new ArrayList<>();
    for (String text : texts("texts.b64")) {
      answers.add(check(comment, text));
      off.add(check(unchecked, text));
    }
    List<Double> ms = new ArrayList<>();
    for (String text : texts("timed.b64")) {
      double[] runs = new double[50];
      for (int i = 0; i < runs.length; i++) runs[i] = timed(comment, text);
      Arrays.sort(runs);
      ms.add(runs[25]);
    }
    Files.writeString(Path.of("out-java.json"), "{\"answers\":" + json(answers) + ",\"unchecked\":" + json(off) + ",\"first\":" + first + ",\"ms\":" + ms + "}");
  }
}
